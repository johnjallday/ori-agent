//go:build darwin && cgo

package filesearch

/*
#cgo LDFLAGS: -framework CoreServices -framework CoreFoundation
#include <CoreServices/CoreServices.h>
#include <stdlib.h>

static CFMutableArrayRef newScope(void) {
    return CFArrayCreateMutable(NULL, 0, &kCFTypeArrayCallBacks);
}
static int appendRoot(CFMutableArrayRef scope, const char *root) {
    CFStringRef dir = CFStringCreateWithFileSystemRepresentation(NULL, root);
    if (!dir) return 0;
    CFArrayAppendValue(scope, dir);
    CFRelease(dir);
    return 1;
}
// Keep creation, gathering and teardown on one run loop. Never request
// kMDQueryAllowFSTranslation: it can walk a volume with indexing disabled.
static int gather(CFArrayRef scope, const char *predicate, char *paths, int limit, int width) {
    if (!CFArrayGetCount(scope)) return -1;
    CFStringRef text = CFStringCreateWithCString(NULL, predicate, kCFStringEncodingUTF8);
    if (!text) return -1;
    MDQueryRef q = MDQueryCreate(NULL, text, NULL, NULL);
    CFRelease(text);
    if (!q) return -1;
    MDQuerySetSearchScope(q, scope, 0);
    int count = 0;
    if (!MDQueryExecute(q, 0)) count = -1;
    else {
        for (int n = 0; n < 16 && !MDQueryIsGatheringComplete(q) && MDQueryGetResultCount(q) < limit; n++)
            CFRunLoopRunInMode(kCFRunLoopDefaultMode, .01, false);
        MDQueryDisableUpdates(q);
        CFIndex total = MDQueryGetResultCount(q);
        for (CFIndex i = 0; i < total && i < limit; i++) {
            MDItemRef item = (MDItemRef)MDQueryGetResultAtIndex(q, i);
            if (!item) continue;
            CFTypeRef path = MDItemCopyAttribute(item, kMDItemPath);
            if (!path) continue;
            if (CFGetTypeID(path) == CFStringGetTypeID() && CFStringGetFileSystemRepresentation(path, paths + count*width, width)) count++;
            CFRelease(path);
        }
    }
    MDQueryStop(q);
    CFRelease(q);
    return count;
}
*/
import "C"

import (
	"context"
	"strings"
	"unicode"
	"unsafe"
)

func HostNativeSearch() NativeSearch { return spotlight }

func spotlight(ctx context.Context, roots []string, term string) ([]string, error) {
	// Use a literal word as a superset hint. Never interpolate a predicate,
	// wildcard, quote or escape from user input. Ori applies the full term.
	word := ""
	for _, w := range strings.FieldsFunc(term, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		if len(w) > len(word) {
			word = w
		}
	}
	if word == "" || len(roots) == 0 || ctx.Err() != nil {
		return nil, nil
	}
	scope := C.newScope()
	if scope == 0 {
		return nil, ErrUnavailable
	}
	defer C.CFRelease(C.CFTypeRef(scope))
	for _, root := range roots {
		p := C.CString(root)
		ok := C.appendRoot(scope, p)
		C.free(unsafe.Pointer(p))
		if ok == 0 {
			return nil, ErrUnavailable
		}
	}
	predicate := C.CString(`kMDItemFSName == "*` + word + `*"cd`)
	defer C.free(unsafe.Pointer(predicate))
	const width = 4097
	paths := make([]C.char, maxNative*width)
	n := int(C.gather(C.CFArrayRef(scope), predicate, &paths[0], maxNative, width))
	if n < 0 || ctx.Err() != nil {
		return nil, ErrUnavailable
	}
	out := make([]string, 0, n)
	for i := range n {
		out = append(out, C.GoString(&paths[i*width]))
	}
	return out, nil
}
