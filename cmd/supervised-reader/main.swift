import AppKit
import WebKit

// The only client input is a closed Plan on an inherited pipe. There is no
// browser-control channel. EOF (parent death), close, timeout and a single
// result all end this process and its nonpersistent data store.
func finish(_ reason: String, plan: Plan? = nil, values: [String: [String]]? = nil) -> Never {
    struct Result: Encodable {
        let stop: String
        let plan: Plan?
        let values: [String: [String]]?
    }
    if let data = try? JSONEncoder().encode(Result(stop: reason, plan: plan, values: values)) {
        FileHandle.standardOutput.write(data)
    }
    exit(0)
}

final class LocalPages: NSObject, WKURLSchemeHandler {
    let site: Site
    init(_ site: Site) { self.site = site }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, task.request.httpMethod == "GET",
              url == site.signIn || url == site.page else { finish("destination") }
        let bytes = Data((url == site.signIn ? site.login : site.document).utf8)
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: bytes.count, textEncodingName: "utf-8"))
        task.didReceive(bytes)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

// Native pane above the page, not a page listener. Selection cannot activate
// a link or dispatch a click to the site below it.
final class Picker: NSView {
    override var isFlipped: Bool { true }
    var pick: ((NSPoint) -> Void)?
    override func mouseDown(with event: NSEvent) { pick?(convert(event.locationInWindow, from: nil)) }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
}

@MainActor
final class Reader: NSObject, WKNavigationDelegate, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 670),
                          styleMask: [.titled, .closable], backing: .buffered, defer: false)
    let web: WKWebView
    let picker: Picker
    let status = NSTextField(wrappingLabelWithString: "Observation off. Sign in with the fictional values and open your page.")
    let action = NSButton(title: "Enable selection", target: nil, action: nil)
    let teaching: Bool
    var plan: Plan
    var site: Site { plan.site }
    private var started = false
    private var entered = false
    private var ready = false
    private var busy = false

    init(_ plan: Plan) {
        self.plan = plan
        teaching = plan.layout == 0
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.setURLSchemeHandler(LocalPages(plan.site), forURLScheme: "ori-sample")
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        let frame = NSRect(x: 0, y: 0, width: 760, height: 552)
        web = WKWebView(frame: frame, configuration: config)
        picker = Picker(frame: frame)
        super.init()
        guard !web.configuration.websiteDataStore.isPersistent else { finish("unsupported") }
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = false
        web.allowsLinkPreview = false
        picker.isHidden = true
        picker.pick = { [weak self] point in self?.inspect(point: point) }
        window.title = "Ori  /  Temporary browser  ·  Fictional only"
        window.delegate = self
        window.isRestorable = false
        let heading = NSTextField(labelWithString: "\(site.host)   /   \(site.area)   ·   \(site.account)")
        heading.font = .boldSystemFont(ofSize: 16)
        heading.frame = NSRect(x: 24, y: 628, width: 520, height: 24)
        status.frame = NSRect(x: 24, y: 560, width: 515, height: 62)
        action.frame = NSRect(x: 542, y: 589, width: 200, height: 36)
        action.target = self
        action.action = #selector(authorize)
        action.isEnabled = false
        if !teaching { action.title = "Authorize one read" }
        for view in [web, picker, heading, status, action] as [NSView] { window.contentView?.addSubview(view) }
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        web.load(URLRequest(url: site.signIn))
    }

    func windowWillClose(_ notification: Notification) { finish("closed") }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish("closed") }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish("unsupported") }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish("unsupported") }
    func webView(_ webView: WKWebView, decidePolicyFor nav: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = nav.request.url
        guard nav.targetFrame?.isMainFrame == true, nav.request.httpMethod == "GET",
              (!started && url == site.signIn) ||
              (started && !entered && nav.navigationType == .linkActivated && url == site.page) else {
            decisionHandler(.cancel)
            finish(url == site.signIn ? "expired" : "destination")
        }
        started = true
        entered = url == site.page
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if entered && web.url == site.page {
            ready = true
            action.isEnabled = true
            status.stringValue = teaching ? "Observation off. Enable selection to point out fields. Close to discard."
                : "Observation off. Check the account and page, then authorize once: " + plan.fields.joined(separator: ", ")
        }
        #if READER_TEST
        driveOwner(self)
        #endif
    }

    @objc func authorize() {
        guard ready, !busy, action.isEnabled else { return }
        if teaching && picker.isHidden {
            window.makeFirstResponder(nil)
            picker.isHidden = false
            action.title = "Test selected fields"
            updateSelection()
        } else {
            inspect(point: nil)
        }
    }

    private func updateSelection() {
        let required = site == .card ? "Include Period and one other field." : "Include all four loan fields."
        status.stringValue = "Click a row to select or remove it. \(required)\nSelected: " + plan.fields.joined(separator: ", ")
        action.isEnabled = plan.valid && plan.layout != 0
    }

    private func inspect(point: NSPoint?) {
        guard ready, !busy, web.url == site.page, !web.isLoading,
              point == nil ? (plan.valid && plan.layout != 0) : (teaching && !picker.isHidden) else { return }
        busy = true
        action.isEnabled = false
        let args: [String: Any] = ["expected": site.page.absoluteString, "area": site.area, "account": site.account,
            "schema": site.fields, "layout": plan.layout, "approved": point == nil ? plan.fields : [],
            "x": point?.x ?? -1, "y": point?.y ?? -1]
        web.callAsyncJavaScript(project, arguments: args, in: nil, in: .defaultClient) { [self] result in
            guard ready, !web.isLoading, web.url == site.page, case .success(let raw) = result else { finish("unsupported") }
            if let stop = raw as? String, ["layout", "account", "unsupported"].contains(stop) { finish(stop) }
            guard let answer = raw as? [String: Any], let layout = answer["version"] as? Int,
                  let values = answer["values"] as? [String: [String]],
                  (layout == 1 || layout == 2), (plan.layout == 0 || plan.layout == layout) else { finish("layout") }
            if point == nil {
                guard Set(values.keys) == Set(plan.fields) else { finish("unsupported") }
                finish("", plan: plan, values: values)
            }
            guard values.isEmpty else { finish("unsupported") }
            if let name = answer["hit"] as? String, site.fields.contains(name) {
                plan.layout = layout
                if plan.fields.contains(name) { plan.fields.removeAll { $0 == name } }
                else { plan.fields.append(name) }
            }
            busy = false
            updateSelection()
        }
    }
}

guard let line = readLine(), line.utf8.count <= 1024,
      let plan = try? JSONDecoder().decode(Plan.self, from: Data(line.utf8)), plan.valid else { exit(1) }
DispatchQueue.global().async {
    var byte: UInt8 = 0
    _ = read(STDIN_FILENO, &byte, 1)
    exit(1)
}
DispatchQueue.global().asyncAfter(deadline: .now() + 180) { exit(1) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
MainActor.assumeIsolated {
    let reader = Reader(plan)
    withExtendedLifetime(reader) { app.run() }
}
