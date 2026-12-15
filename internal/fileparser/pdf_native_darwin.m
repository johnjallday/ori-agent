//go:build darwin && cgo

#import <PDFKit/PDFKit.h>
#import <Vision/Vision.h>

// The worker has only the approved bytes. No URL, password prompt, PDFView,
// annotation action or external document is involved. NSData owns its copy.
void *oriOpenPDF(const void *bytes, size_t size, long *total) {
    @autoreleasepool {
        PDFDocument *doc = nil;
        @try {
            doc = [[PDFDocument alloc] initWithData:[NSData dataWithBytes:bytes length:size]];
            if (doc.isLocked || !doc.allowsCopying) {
                if (doc) *total = -1;
            } else if (doc.pageCount > 0 && doc.pageCount <= LONG_MAX) {
                *total = (long)doc.pageCount;
                return doc;
            }
        } @catch (NSException *exception) {
            // Never forward parser diagnostics or the exception's contents.
        }
        [doc release];
        return NULL;
    }
}

void oriClosePDF(void *doc) {
    @autoreleasepool { [(PDFDocument *)doc release]; }
}

static size_t copyText(NSString *text, void *out, size_t cap) {
    NSUInteger used = 0;
    [text getBytes:out maxLength:cap usedLength:&used encoding:NSUTF8StringEncoding
           options:0 range:NSMakeRange(0, text.length) remainingRange:NULL];
    return used;
}

size_t oriPageText(void *doc, long page, void *out, size_t cap) {
    @autoreleasepool {
        @try {
            PDFPage *p = [(PDFDocument *)doc pageAtIndex:page-1];
            return copyText(p.string, out, cap);
        } @catch (NSException *exception) {
            return 0;
        }
    }
}

// Render the crop box (including rotation) on a fixed canvas, independent
// of dimensions declared by the PDF. Shared with Library's legacy renderer.
CGImageRef oriRenderPage(CGPDFPageRef page) {
    if (!page) return NULL;
    const size_t edge = 1800;
    CGColorSpaceRef gray = CGColorSpaceCreateDeviceGray();
    if (!gray) return NULL;
    CGContextRef ctx = CGBitmapContextCreate(NULL, edge, edge, 8, 0, gray, (CGBitmapInfo)kCGImageAlphaNone);
    CGColorSpaceRelease(gray);
    if (!ctx) return NULL;
    CGRect bounds = CGRectMake(0, 0, edge, edge);
    CGContextSetGrayFillColor(ctx, 1, 1);
    CGContextFillRect(ctx, bounds);
    CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, bounds, 0, true));
    CGContextDrawPDFPage(ctx, page);
    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    return image;
}

// -1: language support unavailable; -2: failed read; 0: no recognized text.
long oriScanPDF(void *doc, long page, void *out, size_t cap) {
    @autoreleasepool {
        CGImageRef image = NULL;
        @try {
            if (@available(macOS 13.0, *)) {
                VNRecognizeTextRequest *request = [[[VNRecognizeTextRequest alloc] init] autorelease];
                request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
                NSArray *languages = [request supportedRecognitionLanguagesAndReturnError:nil];
                if (![languages containsObject:@"ko-KR"] || ![languages containsObject:@"en-US"]) return -1;
                request.recognitionLanguages = @[@"ko-KR", @"en-US"];
                PDFPage *p = [(PDFDocument *)doc pageAtIndex:page-1];
                image = oriRenderPage(p.pageRef);
                if (!image) return -2;
                VNImageRequestHandler *handler = [[[VNImageRequestHandler alloc] initWithCGImage:image options:@{}] autorelease];
                if (![handler performRequests:@[request] error:nil]) return -2;
                NSMutableString *text = [NSMutableString string];
                for (VNRecognizedTextObservation *line in request.results) {
                    NSString *candidate = [line topCandidates:1].firstObject.string;
                    if (!candidate.length) continue;
                    if (text.length) [text appendString:@"\n"];
                    [text appendString:candidate];
                    if (text.length >= cap) break;
                }
                return (long)copyText(text, out, cap);
            }
            return -1;
        } @catch (NSException *exception) {
            return -2;
        } @finally {
            if (image) CGImageRelease(image);
        }
    }
}
