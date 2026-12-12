//go:build darwin && cgo

package filesearch

/*
#include <CoreFoundation/CoreFoundation.h>
#include <stdlib.h>
#include <string.h>
#include <sys/attr.h>
#include <sys/mount.h>
#include <unistd.h>
#include <uuid/uuid.h>

static int readVolumeUUID(int fd, char *text) {
    struct attrlist attrs = { .bitmapcount = ATTR_BIT_MAP_COUNT, .volattr = ATTR_VOL_INFO | ATTR_VOL_UUID };
    struct { uint32_t length; uuid_t uuid; } result = {0};
    if (fgetattrlist(fd, &attrs, &result, sizeof(result), 0) != 0 ||
        result.length != sizeof(result) || uuid_is_null(result.uuid)) return 0;
    uuid_unparse_lower(result.uuid, text);
    return 1;
}

// Finder treats a /.vol pseudo-path as an ordinary filename on some
// mounts. Give Launch Services an actual file-reference URL, not a path.
static int referenceURL(const char *pin, char *out, int size) {
    CFURLRef path = CFURLCreateFromFileSystemRepresentation(NULL, (const UInt8 *)pin, strlen(pin), false);
    if (!path) return 0;
    CFURLRef ref = CFURLCreateFileReferenceURL(NULL, path, NULL);
    CFRelease(path);
    if (!ref) return 0;
    int ok = CFURLIsFileReferenceURL(ref) && CFStringGetCString(CFURLGetString(ref), out, size, kCFStringEncodingUTF8);
    CFRelease(ref);
    return ok;
}
*/
import "C"

import "unsafe"

const hasFileReferences = true

func fileReferenceURL(pin string) string {
	path := C.CString(pin)
	defer C.free(unsafe.Pointer(path))
	var text [256]C.char
	if C.referenceURL(path, &text[0], C.int(len(text))) == 0 {
		return ""
	}
	return C.GoString(&text[0])
}

func volumeUUID(fd int) string {
	var text [37]C.char
	if C.readVolumeUUID(C.int(fd), &text[0]) == 0 {
		return ""
	}
	return C.GoString(&text[0])
}
