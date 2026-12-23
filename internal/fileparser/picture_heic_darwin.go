//go:build darwin && cgo

package fileparser

/*
#cgo LDFLAGS: -framework CoreFoundation -framework CoreGraphics -framework ImageIO
#include <CoreGraphics/CoreGraphics.h>
#include <ImageIO/ImageIO.h>

static long long intProperty(CFDictionaryRef props, CFStringRef key) {
    long long n = 0;
    CFTypeRef value = CFDictionaryGetValue(props, key);
    if (!value || CFGetTypeID(value) != CFNumberGetTypeID() ||
        !CFNumberGetValue((CFNumberRef)value, kCFNumberLongLongType, &n)) return 0;
    return n;
}

// Draws the primary picture, upright and scaled to fit edge x edge, on white
// at the top left of out (RGBA rows of stride bytes).
// 0: drawn; -1: unreadable; -2: declares more than maxPixels.
static int drawHEIC(const void *bytes, size_t length, long long maxPixels,
                    int edge, void *out, size_t stride, int *width, int *height) {
    int result = -1;
    CFDataRef input = CFDataCreateWithBytesNoCopy(NULL, bytes, length, kCFAllocatorNull);
    if (!input) return -1;
    CGImageSourceRef source = CGImageSourceCreateWithData(input, NULL);
    CFRelease(input);
    if (!source) return -1;
    size_t index = CGImageSourceGetPrimaryImageIndex(source);

    // The declared size comes from the header. Nothing is decoded before it passes.
    CFDictionaryRef props = CGImageSourceCopyPropertiesAtIndex(source, index, NULL);
    long long w = 0, h = 0;
    if (props) {
        w = intProperty(props, kCGImagePropertyPixelWidth);
        h = intProperty(props, kCGImagePropertyPixelHeight);
        CFRelease(props);
    }
    if (w < 1 || h < 1) {
        CFRelease(source);
        return -1;
    }
    if (w > maxPixels / h) {
        CFRelease(source);
        return -2;
    }

    CFNumberRef size = CFNumberCreate(NULL, kCFNumberIntType, &edge);
    const void *keys[] = {
        kCGImageSourceCreateThumbnailFromImageAlways,
        kCGImageSourceCreateThumbnailWithTransform,
        kCGImageSourceThumbnailMaxPixelSize,
        kCGImageSourceShouldCache,
    };
    const void *values[] = {kCFBooleanTrue, kCFBooleanTrue, size, kCFBooleanFalse};
    CFDictionaryRef options = size ? CFDictionaryCreate(NULL, keys, values, 4,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks) : NULL;
    CGImageRef image = options ? CGImageSourceCreateThumbnailAtIndex(source, index, options) : NULL;
    if (options) CFRelease(options);
    if (size) CFRelease(size);
    CFRelease(source);
    if (!image) return -1;

    size_t iw = CGImageGetWidth(image), ih = CGImageGetHeight(image);
    // iPhone photos are Display P3. The copy carries no profile, so its pixels are sRGB.
    CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (srgb && iw > 0 && ih > 0 && iw <= (size_t)edge && ih <= (size_t)edge) {
        CGContextRef ctx = CGBitmapContextCreate(out, iw, ih, 8, stride, srgb,
            (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
        if (ctx) {
            CGRect bounds = CGRectMake(0, 0, iw, ih);
            CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
            CGContextFillRect(ctx, bounds);
            CGContextDrawImage(ctx, bounds, image);
            CGContextRelease(ctx);
            *width = (int)iw;
            *height = (int)ih;
            result = 0;
        }
    }
    if (srgb) CGColorSpaceRelease(srgb);
    CGImageRelease(image);
    return result;
}
*/
import "C"

import (
	"image"
	"unsafe"
)

const nativeHEIC = true

func drawHEIC(data []byte, out *image.RGBA) (int, int, error) {
	if len(data) == 0 {
		return 0, 0, ErrParseFailed
	}
	var w, h C.int
	switch C.drawHEIC(unsafe.Pointer(&data[0]), C.size_t(len(data)), PictureMaxPixels,
		PictureEdge, unsafe.Pointer(&out.Pix[0]), C.size_t(out.Stride), &w, &h) {
	case 0:
		return int(w), int(h), nil
	case -2:
		return 0, 0, ErrPictureTooLarge
	}
	return 0, 0, ErrParseFailed
}
