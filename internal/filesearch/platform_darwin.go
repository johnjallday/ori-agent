package filesearch

import "github.com/johnjallday/ori-agent/internal/platform"

func HostCapabilities() Capabilities {
	return Capabilities{IndexedFilenames: true, ChangeTracking: true, NativeSearch: HostNativeSearch() != nil, DesktopActions: hasFileReferences && !platform.DesktopOpenDisabled()}
}

// FSEvents.h: MustScanSubDirs, UserDropped, KernelDropped, EventIdsWrapped,
// RootChanged, Mount and Unmount invalidate the incremental view.
func needsReconciliation(flags uint32) bool { return flags&(0x0f|0x20|0x40|0x80) != 0 }
