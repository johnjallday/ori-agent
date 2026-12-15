//go:build darwin && cgo

package fileparser

/*
#cgo LDFLAGS: -framework Foundation -framework PDFKit -framework Vision -framework CoreGraphics
#include <mach/mach.h>
static bool withinPDFMemory(void) {
    task_vm_info_data_t info;
    mach_msg_type_number_t size = TASK_VM_INFO_COUNT;
    return task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &size) == KERN_SUCCESS
        && info.phys_footprint <= (320ULL << 20);
}
void *oriOpenPDF(const void *, size_t, long *);
void oriClosePDF(void *);
size_t oriPageText(void *, long, void *, size_t);
long oriScanPDF(void *, long, void *, size_t);
*/
import "C"
import "unsafe"

const nativePDF = true

// The Go heap watchdog cannot see PDFKit, CoreGraphics or Vision allocations.
func withinPDFMemory() bool { return bool(C.withinPDFMemory()) }

func recognizePDFPage(data []byte, page int) ocrResult {
	var total C.long
	doc := C.oriOpenPDF(unsafe.Pointer(unsafe.SliceData(data)), C.size_t(len(data)), &total)
	if doc == nil {
		if total == -1 {
			return ocrResult{Problem: PDFProtected}
		}
		return ocrResult{Problem: PDFUnreadable}
	}
	defer C.oriClosePDF(doc)
	if page < 1 || page > int(total) {
		return ocrResult{Problem: PDFUnreadable}
	}
	buf := make([]byte, ocrPageBytes+4)
	n := C.oriScanPDF(doc, C.long(page), unsafe.Pointer(&buf[0]), C.size_t(len(buf)))
	if n == -1 {
		return ocrResult{Problem: OCRUnavailable}
	}
	if n < 0 {
		return ocrResult{Problem: PDFUnreadable}
	}
	text := usablePDFText(string(buf[:n]))
	return ocrResult{Text: utf8Prefix(text, ocrPageBytes), Truncated: n > ocrPageBytes}
}

func openPDFPages(data []byte, limits pdfLimits) pdfPages {
	var total C.long
	doc := C.oriOpenPDF(unsafe.Pointer(unsafe.SliceData(data)), C.size_t(len(data)), &total)
	if doc == nil {
		if total == -1 {
			return pdfPages{Problem: PDFProtected}
		}
		return pdfPages{Problem: PDFUnreadable}
	}
	defer C.oriClosePDF(doc)
	// One extra UTF-8 scalar distinguishes exact fits from truncated pages.
	buf := make([]byte, limits.text+4)
	return collectPDFPages(int(total), limits, func(page int) string {
		n := C.oriPageText(doc, C.long(page), unsafe.Pointer(&buf[0]), C.size_t(len(buf)))
		return usablePDFText(string(buf[:n]))
	})
}
