// Synthetic input for the opt-in macOS browser checks. Run only inside a
// verified disposable demo. The two clues never appear in the filenames.
import AppKit

let box = CGRect(x: 0, y: 0, width: 612, height: 792)
let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)

func draw(_ text: String, in context: CGContext) {
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    (text as NSString).draw(in: CGRect(x: 30, y: 410, width: 555, height: 320),
        withAttributes: [.font: NSFont(name: "AppleSDGothicNeo-Regular", size: 21)!,
                         .foregroundColor: NSColor.black])
}

func make(_ name: String, pages: Int, scans: Set<Int>, options: [CFString: Any] = [:]) throws {
    var bounds = box
    let data = NSMutableData()
    let pdf = CGContext(consumer: CGDataConsumer(data: data)!, mediaBox: &bounds,
                        options as CFDictionary)!
    for i in 1...pages {
        pdf.beginPDFPage(nil)
        if scans.contains(i) {
            let bitmap = CGContext(data: nil, width: 1224, height: 1584, bitsPerComponent: 8,
                bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            bitmap.scaleBy(x: 2, y: 2)
            bitmap.setFillColor(NSColor.white.cgColor)
            bitmap.fill(box)
            draw("비밀 열쇠는 파란 우산 안에 있다. BLUE LANTERN 481", in: bitmap)
            pdf.draw(bitmap.makeImage()!, in: box)
        } else if i == 120 {
            draw("마지막 장면. 민아: 드디어 집에 왔어. The ferry's final destination is SILVER COVE 936.", in: pdf)
        } else if i == 2 {
            draw("끝", in: pdf)
        } else {
            draw("Scene \(i) — 부산, 새벽.\n민아: 저 배를 타고 가면 우리 집이 보일까?\n준: 안개가 걷히면 보일 거야. 기다리자.\nThe two friends wait for the ferry to leave.", in: pdf)
        }
        pdf.endPDFPage()
    }
    pdf.closePDF()
    try data.write(to: directory.appendingPathComponent(name), options: .withoutOverwriting)
}

try make("Voyage.pdf", pages: 120, scans: [3])
try make("Scans.pdf", pages: 12, scans: Set(1...12))
try make("Locked.pdf", pages: 1, scans: [1], options: [
    kCGPDFContextOwnerPassword: "fixture-owner", kCGPDFContextUserPassword: "fixture-only"
])
