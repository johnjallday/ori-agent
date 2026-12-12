//go:build darwin && cgo

package filesearch

/*
#include <CoreFoundation/CoreFoundation.h>
static double appleDownloadDate(const unsigned char *bytes, int len) {
    CFDataRef data = CFDataCreate(NULL, bytes, len);
    if (!data) return 0;
    CFPropertyListRef value = CFPropertyListCreateWithData(NULL, data, kCFPropertyListImmutable, NULL, NULL);
    CFRelease(data);
    if (!value) return 0;
    double result = 0;
    if (CFGetTypeID(value) == CFDateGetTypeID()) result = CFDateGetAbsoluteTime(value) + kCFAbsoluteTimeIntervalSince1970;
    CFRelease(value);
    return result;
}
*/
import "C"

import "golang.org/x/sys/unix"

// Inspect only the explicit download-date attribute of the same object.
// Do not read content, origin URLs or quarantine data, or infer a download
// from the creation time of a copy.
func downloadDate(parent int, name string, expected *unix.Stat_t) int64 {
	fd, err := unix.Openat(parent, name, unix.O_NOFOLLOW|unix.O_EVTONLY|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
	if err != nil {
		return 0
	}
	defer func() { _ = unix.Close(fd) }()
	var st unix.Stat_t
	if unix.Fstat(fd, &st) != nil || st.Dev != expected.Dev || st.Ino != expected.Ino || st.Btim != expected.Btim || !eligible(&st) || st.Nlink != 1 {
		return 0
	}
	var buf [512]byte
	n, err := unix.Fgetxattr(fd, "com.apple.metadata:kMDItemDownloadedDate", buf[:])
	if err != nil || n <= 0 || n > len(buf) {
		return 0
	}
	seconds := float64(C.appleDownloadDate((*C.uchar)(&buf[0]), C.int(n)))
	if seconds > 0 && seconds < 9e9 {
		return int64(seconds * 1e9)
	}
	return 0
}
