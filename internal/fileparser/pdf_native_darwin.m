//go:build darwin && cgo

#import <PDFKit/PDFKit.h>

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
