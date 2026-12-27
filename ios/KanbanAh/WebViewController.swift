// Shows the app's own files (copied into web/ by the build) and answers js/host.js.
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import WebKit

final class WebViewController: UIViewController {
    static let scheme = "app", host = "kanbanah"

    private(set) var webView: WKWebView!
    private(set) var isReady = false
    let auth = OneDriveAuth()
    private var saved: URL? // a backup on its way to the share sheet
    private var background = UIBackgroundTaskIdentifier.invalid

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(self, forURLScheme: Self.scheme)
        config.userContentController.add(self, name: "kanban")
        webView = WKWebView(frame: view.bounds, configuration: config)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.scrollView.contentInsetAdjustmentBehavior = .never // the page handles the safe areas
        webView.scrollView.bounces = false
        let color = UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 22 / 255, green: 24 / 255, blue: 28 / 255, alpha: 1) : UIColor(red: 243 / 255, green: 244 / 255, blue: 246 / 255, alpha: 1) }
        view.backgroundColor = color
        webView.isOpaque = false
        webView.backgroundColor = color
        #if DEBUG
        webView.isInspectable = true
        #endif
        view.addSubview(webView)
        auth.window = { [weak self] in self?.view.window }
        Reminders.page = self

        // Leaving the app syncs waiting changes; give that a moment to finish.
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(enterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(endBackgroundTime), name: UIApplication.willEnterForegroundNotification, object: nil)
        load()
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-smoke") { Smoke.run(self) }
        #endif
    }

    private func load() {
        isReady = false
        webView.load(URLRequest(url: URL(string: "\(Self.scheme)://\(Self.host)/index.html")!))
    }

    @objc private func enterBackground() {
        endBackgroundTime()
        background = UIApplication.shared.beginBackgroundTask { [weak self] in self?.endBackgroundTime() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in self?.endBackgroundTime() }
    }

    @objc private func endBackgroundTime() {
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }

    // MARK: Talking to the page

    func raise(_ event: String, _ data: Any = NSNull()) { send(["event": event, "data": data]) }

    private func send(_ message: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: message), let text = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("kanbanHost(\(text)); null")
    }

    private func handle(_ method: String, _ args: [String: Any]) async throws -> Any {
        switch method {
        case "ready":
            isReady = true
            Reminders.pageIsReady()
        case "signIn": return try await auth.signIn(clientId: args["clientId"] as? String ?? "")
        case "signOut": auth.signOut()
        case "token": return try await auth.token(rejected: args["rejected"] as? String)
        case "plan": try await Reminders.plan(args["items"] as? [[String: Any]] ?? [])
        case "askNotifications": _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
        case "status": break // shown in the page itself
        default: throw Problem("Unknown request: \(method)")
        }
        return NSNull()
    }
}

struct Problem: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}

extension WebViewController: WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == Self.host,
              let body = message.body as? [String: Any], let id = body["id"] as? Int, let method = body["method"] as? String else { return }
        Task {
            do {
                send(["id": id, "result": try await handle(method, body["args"] as? [String: Any] ?? [:])])
            } catch {
                send(["id": id, "error": error.localizedDescription, "code": error is SignInNeeded ? "signin" : ""])
            }
        }
    }
}

extension WebViewController: WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let root = Bundle.main.bundleURL.appendingPathComponent("web").standardizedFileURL
        let url = task.request.url!
        let file = root.appendingPathComponent(url.path).standardizedFileURL
        guard url.host == Self.host, file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let types = ["js": "text/javascript", "webmanifest": "application/manifest+json"]
        let type = types[file.pathExtension] ?? UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                        headerFields: ["Content-Type": type, "Content-Length": "\(data.count)", "Cache-Control": "no-cache"])!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

extension WebViewController: WKNavigationDelegate, WKUIDelegate {
    // Only the app's own files may run in this window.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
        if action.shouldPerformDownload { return decisionHandler(.download) }
        let url = action.request.url
        decisionHandler(url?.scheme == Self.scheme && url?.host == Self.host ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme == "https", url.host == "entra.microsoft.com" { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}

extension WebViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        saved = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
        completionHandler(saved)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let saved else { return }
        let sheet = UIActivityViewController(activityItems: [saved], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: saved.deletingLastPathComponent()) }
        present(sheet, animated: true)
    }
}
