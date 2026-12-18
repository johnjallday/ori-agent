//go:build darwin && cgo

package awayreview

/*
#include <pthread/qos.h>
#include <sys/qos.h>
*/
import "C"

import "runtime"

// QoS is thread-local, not process-wide. Keep the dedicated reader on this
// thread and let Go retire it when the goroutine exits (no UnlockOSThread),
// so neither the monitor nor unrelated server work inherits its priority.
func backgroundReader() bool {
	runtime.LockOSThread()
	return C.pthread_set_qos_class_self_np(C.QOS_CLASS_BACKGROUND, 0) == 0 && C.qos_class_self() == C.QOS_CLASS_BACKGROUND
}
