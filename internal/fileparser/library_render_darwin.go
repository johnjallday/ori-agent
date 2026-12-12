//go:build darwin && cgo

package fileparser

/*
#cgo LDFLAGS: -framework CoreFoundation -framework CoreGraphics -framework ImageIO
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>

// Respect the crop box, orientation and aspect ratio. A fixed canvas bounds
// memory even if an untrusted PDF declares an extremely large page.
static CFMutableDataRef render(const void *bytes, size_t length, size_t page) {
    CFDataRef input = CFDataCreate(NULL, bytes, length);
    if (!input) return NULL;
    CGDataProviderRef provider = CGDataProviderCreateWithCFData(input);
    CFRelease(input);
    if (!provider) return NULL;
    CGPDFDocumentRef doc = CGPDFDocumentCreateWithProvider(provider);
    CGDataProviderRelease(provider);
    if (!doc) return NULL;

    CGPDFPageRef p = CGPDFDocumentGetPage(doc, page);
    CGColorSpaceRef gray = CGColorSpaceCreateDeviceGray();
    const size_t edge = 1800;
    CGContextRef ctx = gray && p
        ? CGBitmapContextCreate(NULL, edge, edge, 8, 0, gray, kCGImageAlphaNone)
        : NULL;
    if (gray) CGColorSpaceRelease(gray);
    if (!ctx) {
        CGPDFDocumentRelease(doc);
        return NULL;
    }
    CGRect bounds = CGRectMake(0, 0, edge, edge);
    CGContextSetGrayFillColor(ctx, 1, 1);
    CGContextFillRect(ctx, bounds);
    CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(p, kCGPDFCropBox, bounds, 0, true));
    CGContextDrawPDFPage(ctx, p);
    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    CGPDFDocumentRelease(doc);
    if (!image) return NULL;

    CFMutableDataRef buf = CFDataCreateMutable(NULL, 0);
    CGImageDestinationRef dest = buf
        ? CGImageDestinationCreateWithData(buf, CFSTR("public.png"), 1, NULL)
        : NULL;
    if (!dest) {
        if (buf) CFRelease(buf);
        CGImageRelease(image);
        return NULL;
    }
    CGImageDestinationAddImage(dest, image, NULL);
    bool ok = CGImageDestinationFinalize(dest);
    CGImageRelease(image);
    CFRelease(dest);
    if (!ok) {
        CFRelease(buf);
        return NULL;
    }
    return buf;
}
*/
import "C"
import "unsafe"

// Rasterize a single bounded grayscale page in the disposable parser child.
func renderLibraryPage(data []byte, page int) []byte {
	if len(data) == 0 {
		return nil
	}
	buf := C.render(unsafe.Pointer(&data[0]), C.size_t(len(data)), C.size_t(page))
	if buf == 0 {
		return nil
	}
	defer C.CFRelease(C.CFTypeRef(buf))
	n := C.CFDataGetLength(C.CFDataRef(buf))
	if n <= 0 || n > 4<<20 {
		return nil
	}
	return C.GoBytes(unsafe.Pointer(C.CFDataGetBytePtr(C.CFDataRef(buf))), C.int(n))
}
