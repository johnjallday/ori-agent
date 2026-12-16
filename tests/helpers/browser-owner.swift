// Test executable only. Exercise the fictional website with an owner standing
// in for a person. Not linked into the shipped helper. Never drive other apps.
import AppKit
import WebKit

@MainActor
func driveOwner(_ reader: Reader) {
    let web = reader.web
    let scenario = CommandLine.arguments.dropFirst().first ?? (reader.teaching ? "current" : "later")
    if web.url == reader.site.signIn {
        precondition(!reader.action.isEnabled && reader.picker.isHidden)
        reader.authorize()
        guard scenario != "wait" else { return }
        // Never use a person's default profile, even to test isolation. Seed
        // a separate WebKit profile and verify the actual view cannot see it.
        let other = WKWebsiteDataStore.nonPersistent()
        let marker = HTTPCookie(properties: [.domain: reader.site.host, .path: "/", .name: "probe", .value: "separate"])!
        other.httpCookieStore.setCookie(marker) {
            other.httpCookieStore.getAllCookies { cookies in
                precondition(!other.isPersistent && cookies.contains { $0.name == "probe" })
                web.configuration.websiteDataStore.httpCookieStore.getAllCookies { own in
                    precondition(own.isEmpty)
                    signIn(web)
                }
            }
        }
        return
    }
    @MainActor func signIn(_ web: WKWebView) {
        web.evaluateJavaScript("""
            if (!document.querySelector('#open').hidden || !document.querySelector('#second').hidden) throw Error();
            document.querySelector('#pass').value='maple-demo'; document.querySelector('#next').click();
            if (!document.querySelector('#open').hidden) throw Error();
            document.querySelector('#code').value='314159'; document.querySelector('#verify').click();
            document.querySelector('#open').click();
        """)
    }
    let button = ["later", "layout", "wrong", "duplicate", "expired", "away"].contains(scenario) ? scenario : ""
    web.callAsyncJavaScript("""
        if (document.querySelector('input')) throw Error();
        if (target) document.getElementById(target).click();
        if (test === 'unsupported') document.body.append(document.createElement('form'));
        return Array.from(document.querySelectorAll('main section'), row => row.getBoundingClientRect().y + 10);
    """, arguments: ["target": button, "test": scenario], in: nil, in: .page) { result in
        if button == "expired" || button == "away" { return }
        guard case .success(let raw) = result, var points = raw as? [CGFloat] else { exit(2) }
        if scenario == "partial" { points = Array(points.prefix(2)) }
        if scenario == "edit" { points += [points[1]] }
        if !reader.teaching { points = [] }
        let rows = points
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            reader.authorize()
            if reader.teaching { pick(reader, rows[...]) }
        }
    }
}

@MainActor
private func pick(_ reader: Reader, _ points: ArraySlice<CGFloat>) {
    guard let y = points.first else {
        if let dir = ProcessInfo.processInfo.environment["ORI_READER_EVIDENCE"], reader.action.isEnabled {
            // Only in a test build, and never during authentication.
            reader.web.takeSnapshot(with: nil) { image, _ in
                let bitmap = NSBitmapImageRep(data: image!.tiffRepresentation!)!
                let data = bitmap.representation(using: .png, properties: [:])!
                try! data.write(to: URL(fileURLWithPath: dir).appendingPathComponent(reader.site.area + ".png"))
                reader.authorize()
            }
        } else { reader.authorize() }
        return
    }
    let pt = reader.picker.convert(NSPoint(x: 100, y: y), to: nil)
    guard let click = NSEvent.mouseEvent(with: .leftMouseDown, location: pt, modifierFlags: [], timestamp: 0,
        windowNumber: reader.window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) else { exit(3) }
    let target = reader.window.contentView?.hitTest(pt)
    precondition(target === reader.picker)
    // macOS may consume the first window event to bring a background test
    // window forward. Deliver to the actual hit view, then wait for WebKit's
    // projection instead of assuming every click completes within 120 ms.
    let before = reader.plan.fields
    target?.mouseDown(with: click)
    func advance(_ attempts: Int) {
        if reader.plan.fields != before {
            pick(reader, points.dropFirst())
        } else if attempts > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.025) { advance(attempts - 1) }
        } else { exit(4) }
    }
    advance(100)
}
