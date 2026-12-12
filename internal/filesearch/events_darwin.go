//go:build darwin && cgo

package filesearch

/*
#include <CoreServices/CoreServices.h>
#include <stdlib.h>
#include <string.h>
#include <pthread.h>

// Never block the event stream on SQLite or hold a Go pointer in a callback.
// Losing any part of a batch invalidates it; the engine will reconcile.
typedef struct {
    char paths[128][1024];
    unsigned int count, flags;
} eventBatch;
typedef struct {
    FSEventStreamRef stream;
    dispatch_queue_t queue;
    pthread_mutex_t lock;
    eventBatch pending;
} subscription;

static void recordEvents(ConstFSEventStreamRef stream,void *ctx,size_t n,void *raw,const FSEventStreamEventFlags flags[],const FSEventStreamEventId ids[]) {
    subscription *s = ctx;
    char **paths = raw;
    pthread_mutex_lock(&s->lock);
    eventBatch *b = &s->pending;
    for (size_t i = 0; i < n; i++) {
        b->flags |= flags[i];
        if (b->count >= 128 || strlen(paths[i]) >= sizeof(b->paths[0])) {
            b->flags |= kFSEventStreamEventFlagMustScanSubDirs;
            break;
        }
        strlcpy(b->paths[b->count++], paths[i], sizeof(b->paths[0]));
    }
    pthread_mutex_unlock(&s->lock);
}
static void drained(void *ctx) {}
static void disposeSubscription(subscription *s) {
    if (s->stream) {
        FSEventStreamInvalidate(s->stream);
        FSEventStreamRelease(s->stream);
    }
    if (s->queue) {
        dispatch_sync_f(s->queue, NULL, drained);
        dispatch_release(s->queue);
    }
    pthread_mutex_destroy(&s->lock);
    free(s);
}
static subscription *subscribe(const char *path) {
    CFStringRef dir = CFStringCreateWithFileSystemRepresentation(NULL, path);
    if (!dir) return NULL;
    CFArrayRef roots = CFArrayCreate(NULL, (const void **)&dir, 1, &kCFTypeArrayCallBacks);
    CFRelease(dir);
    if (!roots) return NULL;
    subscription *s = calloc(1, sizeof(subscription));
    if (!s || pthread_mutex_init(&s->lock, NULL)) { CFRelease(roots); free(s); return NULL; }
    FSEventStreamContext ctx = {0,s,NULL,NULL,NULL};
    s->stream = FSEventStreamCreate(NULL, recordEvents, &ctx, roots, kFSEventStreamEventIdSinceNow, .15,
        kFSEventStreamCreateFlagFileEvents | kFSEventStreamCreateFlagWatchRoot);
    CFRelease(roots);
    s->queue = dispatch_queue_create("ori.search.changes",DISPATCH_QUEUE_SERIAL);
    if (!s->stream || !s->queue) { disposeSubscription(s); return NULL; }
    FSEventStreamSetDispatchQueue(s->stream, s->queue);
    if (!FSEventStreamStart(s->stream)) { disposeSubscription(s); return NULL; }
    return s;
}
static int drain(subscription *s, eventBatch *events) {
    pthread_mutex_lock(&s->lock);
    unsigned int count = s->pending.count;
    events->flags = s->pending.flags;
    if (count) memcpy(events->paths,s->pending.paths,count*sizeof(events->paths[0]));
    s->pending.count = s->pending.flags = 0;
    pthread_mutex_unlock(&s->lock);
    return count;
}
*/
import "C"

import (
	"path/filepath"
	"strings"
	"unsafe"
)

type eventStream struct {
	root  string
	ref   *C.subscription
	batch C.eventBatch
}

func watchRoot(root string) changeStream {
	path := C.CString(root)
	defer C.free(unsafe.Pointer(path))
	ref := C.subscribe(path)
	if ref == nil {
		return nil
	}
	return &eventStream{root: root, ref: ref}
}

func (s *eventStream) close() {
	C.FSEventStreamStop(s.ref.stream)
	C.disposeSubscription(s.ref)
}

func (s *eventStream) changes() ([]string, bool) {
	n := int(C.drain(s.ref, &s.batch))
	// Directory topology changes can affect a whole subtree, not one leaf.
	if needsReconciliation(uint32(s.batch.flags)) || s.batch.flags&C.kFSEventStreamEventFlagItemIsDir != 0 {
		return nil, true
	}
	var rels []string
	for i := range n {
		path := C.GoString(&s.batch.paths[i][0])
		if !strings.HasPrefix(path, s.root+"/") {
			path = strings.TrimPrefix(path, "/System/Volumes/Data")
		}
		rel, err := filepath.Rel(s.root, path)
		if err != nil || !filepath.IsLocal(rel) {
			return nil, true
		}
		if allowedRelative(rel) {
			rels = append(rels, rel)
		}
	}
	return rels, false
}
