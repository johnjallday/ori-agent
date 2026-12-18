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

func resources(ctx context.Context, manual bool) sample {
	var s sample
	var load C.host_cpu_load_info_data_t
	if C.ticks(&load) == 0 {
		s.block = "CPU check unavailable."
		return s
	}
	for i, t := range load.cpu_ticks {
		s.cpu[i] = uint32(t)
	}
	s.block = memoryHold()
	if s.block == "" {
		s.block = powerHold(manual)
	}
	// Open apps are not evidence of resource pressure. Only an unattended
	// review should inspect the process list.
	if s.block == "" && !manual {
		s.block = mediaHold(ctx)
	}
	return s
}

func memoryHold() string {
	pressure, err := unix.SysctlUint32("kern.memorystatus_vm_pressure_level")
	switch {
	case err != nil || pressure == 0:
		return "Memory check unavailable."
	case pressure != 1:
		return memoryPressure
	}
	return ""
}

func powerHold(manual bool) string {
	switch C.power() {
	case -1:
		return "Power check unavailable."
	case 0:
		return batteryHold(manual, C.IOPSGetBatteryWarningLevel())
	}
	return ""
}

func batteryHold(manual bool, warning C.IOPSLowBatteryWarningLevel) string {
	if !manual {
		return "Connect this Mac to external power."
	}
	switch warning {
	case C.kIOPSLowBatteryWarningNone:
		return ""
	case C.kIOPSLowBatteryWarningEarly, C.kIOPSLowBatteryWarningFinal:
		return "Low battery. Plug in this Mac."
	default:
		return "Battery check unavailable."
	}
}

func mediaHold(ctx context.Context) string {
	// Only executable names, not arguments. Never persist the list.
	ctx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, "/bin/ps", "-Aww", "-o", "comm=").Output()
	if err != nil || len(out) == 0 {
		return "Recording and rendering check unavailable."
	}
	if name := mediaApp(string(out)); name != "" {
		return name + " is open."
	}
	return ""
}
