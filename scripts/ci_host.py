"""Read-only macOS host counters for the local unit queue and timing probes."""
import ctypes as c
import os
import sys
import time
from typing import NamedTuple


class Sample(NamedTuple):
    ticks: tuple  # user, system, idle, nice; cumulative across all CPUs
    pressure: int
    thermal: int

    def idle_since(self, previous):
        delta = [end - start for start, end in zip(previous.ticks, self.ticks)]
        if min(delta) < 0 or not sum(delta):  # includes rollover or a stale sample
            raise ValueError('invalid CPU counters')
        return delta[2] / sum(delta)


class MacHost:
    """Use instantaneous pressure levels, not pmset's history of warnings."""

    def __init__(self):
        if sys.platform != 'darwin':
            raise OSError('macOS host readings unavailable')
        self.kernel = c.CDLL(None)
        self.host = self.kernel.mach_host_self()
        self.foundation = c.CDLL('/System/Library/Frameworks/Foundation.framework/Foundation')
        objc = c.CDLL('/usr/lib/libobjc.A.dylib')
        pointer = c.c_void_p
        objc.objc_getClass.restype = objc.sel_registerName.restype = pointer
        # Match each message's fixed signature (variadic calls differ on arm64).
        message = ('objc_msgSend', objc)
        send = c.CFUNCTYPE(pointer, pointer, pointer)(message)
        responds = c.CFUNCTYPE(c.c_bool, pointer, pointer, pointer)(message)
        cls = objc.objc_getClass(b'NSProcessInfo')
        self.info = send(cls, objc.sel_registerName(b'processInfo'))
        self.thermal = objc.sel_registerName(b'thermalState')
        if not self.info or not responds(self.info, objc.sel_registerName(b'respondsToSelector:'), self.thermal):
            raise OSError('thermal state unavailable')
        self.send = c.CFUNCTYPE(c.c_long, pointer, pointer)(message)

    def sample(self):
        ticks = (c.c_uint * 4)()
        count = c.c_uint(len(ticks))
        # HOST_CPU_LOAD_INFO = 3; host_cpu_load_info_data_t is four natural_t's.
        if self.kernel.host_statistics(self.host, 3, ticks, c.byref(count)) or count.value != len(ticks):
            raise OSError('CPU load unavailable')
        pressure = c.c_int()
        size = c.c_size_t(c.sizeof(pressure))
        if self.kernel.sysctlbyname(b'kern.memorystatus_vm_pressure_level', c.byref(pressure),
                                   c.byref(size), None, 0) or size.value != c.sizeof(pressure):
            raise OSError('memory pressure unavailable')
        thermal = self.send(self.info, self.thermal)
        if pressure.value not in (1, 2, 4) or thermal not in (0, 1, 2, 3):
            raise ValueError('unknown pressure or thermal state')
        return Sample(tuple(ticks), pressure.value, thermal)


class Headroom:
    """A new grant changes the load. Never reuse evidence from another cohort."""

    def __init__(self):
        self.host = None
        self.previous = None

    def check(self, cohort):
        try:
            if self.host is None:
                if (os.cpu_count() or 0) < 10:
                    raise OSError('fewer than ten available CPUs')
                self.host = MacHost()
            sample = self.host.sample()
            now = time.monotonic()
            if sample.pressure != 1:
                self.previous = None
                return 'wait', 'memory pressure'
            if sample.thermal:
                self.previous = None
                return 'serial', 'thermal pressure'
            if not cohort:
                self.previous = None
                return 'allow', 'first suite'
            if self.previous is None or self.cohort != cohort or now - self.when > 5:
                self.cohort = cohort
                self.previous, self.when, self.good = sample, now, 0
            # A short lock poll must not turn one CPU dip into three votes.
            if now - self.when >= 1:
                idle = sample.idle_since(self.previous)
                self.previous, self.when = sample, now
                self.good = self.good + 1 if idle >= 0.30 else 0
            if self.good >= 3:
                return 'allow', 'sustained CPU headroom'
            return 'wait', 'sustained CPU idle >=30% (three intervals)'
        except (OSError, AttributeError, ValueError, c.ArgumentError) as error:
            self.previous = None
            return 'serial', f'host readings unavailable: {error}'
