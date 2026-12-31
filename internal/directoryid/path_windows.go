package directoryid

import (
	"fmt"

	"golang.org/x/sys/windows"
)

// At uses the volume and file index, as os.SameFile does. FileInfo.Sys on
// Windows does not include them. Request metadata only, not list access.
func At(path string) string {
	return directoryIdentity(path, false)
}

// Generation includes creation time to distinguish a reused file index.
func Generation(path string) string {
	return directoryIdentity(path, true)
}

func directoryIdentity(path string, generation bool) string {
	name, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return ""
	}
	h, err := windows.CreateFile(name, windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return ""
	}
	defer func() { _ = windows.CloseHandle(h) }()
	var info windows.ByHandleFileInformation
	if windows.GetFileInformationByHandle(h, &info) != nil || info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 ||
		info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.FileIndexHigh|info.FileIndexLow == 0 {
		return ""
	}
	id := fmt.Sprintf("%d:%d:%d", info.VolumeSerialNumber, info.FileIndexHigh, info.FileIndexLow)
	if generation {
		if info.CreationTime == (windows.Filetime{}) {
			return ""
		}
		return fmt.Sprintf("%s:b%d", id, info.CreationTime.Nanoseconds())
	}
	return id
}
