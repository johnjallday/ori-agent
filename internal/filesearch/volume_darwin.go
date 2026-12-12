//go:build darwin && cgo

package filesearch

/*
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
*/
import "C"

func volumeUUID(fd int) string {
	var text [37]C.char
	if C.readVolumeUUID(C.int(fd), &text[0]) == 0 {
		return ""
	}
	return C.GoString(&text[0])
}
