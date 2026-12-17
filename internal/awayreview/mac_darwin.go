//go:build darwin && cgo

package awayreview

/*
#cgo LDFLAGS: -framework CoreFoundation -framework IOKit
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/ps/IOPowerSources.h>
#include <IOKit/ps/IOPSKeys.h>
#include <mach/mach.h>

// IOHIDSystem counts time since physical input, independently of which
// application is in front. No event tap, key codes or window titles.
static int64_t idleNS(void) {
    io_service_t hid = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"));
    if (!hid) return -1;
    CFTypeRef value = IORegistryEntryCreateCFProperty(hid, CFSTR("HIDIdleTime"), kCFAllocatorDefault, 0);
    IOObjectRelease(hid);
    if (!value) return -1;
    int64_t idle = -1;
    if (CFGetTypeID(value) == CFNumberGetTypeID() && !CFNumberGetValue(value,kCFNumberSInt64Type,&idle)) idle=-1;
    CFRelease(value);
    return idle;
}
static int power(void) {
    CFTypeRef sources = IOPSCopyPowerSourcesInfo();
    if (!sources) return -1;
    CFStringRef kind = IOPSGetProvidingPowerSourceType(sources);
    int ac = !kind ? -1 : CFEqual(kind, CFSTR(kIOPSACPowerValue));
    CFRelease(sources);
    return ac;
}
static int ticks(host_cpu_load_info_data_t *load) {
    mach_msg_type_number_t count = HOST_CPU_LOAD_INFO_COUNT;
    mach_port_t host = mach_host_self();
    kern_return_t result = host_statistics(host, HOST_CPU_LOAD_INFO, (host_info_t)load, &count);
    mach_port_deallocate(mach_task_self(), host);
    return result == KERN_SUCCESS && count == HOST_CPU_LOAD_INFO_COUNT;
}
*/
import "C"

import (
	"context"
	"os/exec"
	"time"

	"golang.org/x/sys/unix"
)

func idleTime() time.Duration { return time.Duration(C.idleNS()) }

func resources(ctx context.Context) sample {
	var s sample
	var load C.host_cpu_load_info_data_t
	if C.ticks(&load) == 0 {
		s.block = "CPU check unavailable."
		return s
	}
	for i, t := range load.cpu_ticks {
		s.cpu[i] = uint32(t)
	}
	pressure, err := unix.SysctlUint32("kern.memorystatus_vm_pressure_level")
	switch {
	case err != nil || pressure == 0:
		s.block = "Memory check unavailable."
	case pressure != 1:
		s.block = "Waiting for normal memory pressure."
	default:
		switch C.power() {
		case -1:
			s.block = "Power check unavailable."
		case 0:
			s.block = "Connect this Mac to external power."
		default:
			// Only executable names, not arguments. Never persist the list.
			ctx, cancel := context.WithTimeout(ctx, time.Second)
			defer cancel()
			out, err := exec.CommandContext(ctx, "/bin/ps", "-Aww", "-o", "comm=").Output()
			if err != nil || len(out) == 0 {
				s.block = "Recording and rendering check unavailable."
			} else if mediaOpen(string(out)) {
				s.block = "A recording or rendering app is open."
			}
		}
	}
	return s
}
