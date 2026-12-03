import UIKit
import WebKit

// The whole app: afkterm's web page from the Mac, in a web view that's allowed
// to use the microphone without asking again, with Apple's speech recognition
// available to the page (see SpeechBridge).
final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    static let background = UIColor(red: 12 / 255, green: 12 / 255, blue: 14 / 255, alpha: 1)

    private var webView: WKWebView!
    private let speech = SpeechBridge()
    private let problem = ProblemView()
    // The origin on screen, nil until an address is known.
    private var shown: URL?
    private var asking = false

    override func loadView() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        // Replies read aloud in hands-free mode play without a tap first.
        config.mediaTypesRequiringUserActionForPlayback = []
        // Safari's tokens keep the page's checks happy; afkterm-ios lets it know it's in the app.
        config.applicationNameForUserAgent = "Mobile/15E148 Safari/604.1 afkterm-ios/1"
        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: "window.afktermNative={version:1,speech:true,push:true};", injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.add(MessageHandler { [weak self] body in self?.speech.receive(body) }, name: "afktermSpeech")
        content.add(MessageHandler { body in PushBridge.shared.receive(body) }, name: "afktermPush")
        config.userContentController = content

        let web = WKWebView(frame: .zero, configuration: config)
        web.isOpaque = false
        web.backgroundColor = Self.background
        web.scrollView.backgroundColor = Self.background
        // The page lays itself out around the notch and home bar (viewport-fit=cover).
        web.scrollView.contentInsetAdjustmentBehavior = .never
        // A swipe from the left edge opens afkterm's tab drawer, so leave it to the page.
        web.allowsBackForwardNavigationGestures = false
        web.navigationDelegate = self
        web.uiDelegate = self
        if #available(iOS 16.4, *) { web.isInspectable = true }
        speech.webView = web
        PushBridge.shared.webView = web
        PushBridge.shared.open = { [weak self] path in self?.open(path: path) }
        webView = web

        let root = UIView()
        root.backgroundColor = Self.background
        for child in [web, problem] as [UIView] {
            child.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(child)
            NSLayoutConstraint.activate([
                child.topAnchor.constraint(equalTo: root.topAnchor),
                child.bottomAnchor.constraint(equalTo: root.bottomAnchor),
                child.leadingAnchor.constraint(equalTo: root.leadingAnchor),
                child.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            ])
        }
        problem.isHidden = true
        problem.retry = { [weak self] in self?.reload() }
        problem.change = { [weak self] in self?.askForAddress() }
        view = root
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if shown == nil { addressMayHaveChanged() }
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    func addressMayHaveChanged() {
        guard isViewLoaded else { return }
        guard let address = ServerAddress.current else {
            if shown == nil { askForAddress() }
            return
        }
        if shown.map({ !ServerAddress.sameOrigin($0, address) }) ?? true { load(address) }
    }

    private func load(_ url: URL) {
        shown = ServerAddress.origin(url)
        problem.isHidden = true
        webView.load(URLRequest(url: url))
    }

    // A tapped notification: switch to the agent in the running page, or load it.
    private func open(path: String) {
        // Opened from a notification before the page has loaded: start at the agent.
        guard let base = shown ?? ServerAddress.current, let url = URL(string: path, relativeTo: base)?.absoluteURL else { return }
        if let current = webView.url, isMac(current), !webView.isLoading, problem.isHidden {
            let detail = (try? JSONSerialization.data(withJSONObject: ["url": path])).flatMap { String(data: $0, encoding: .utf8) } ?? "{}"
            webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('afkterm-open',{detail:\(detail)}))", completionHandler: nil)
        } else {
            load(url)
        }
    }

    private func reload() {
        guard let shown else { return askForAddress() }
        problem.isHidden = true
        if webView.url == nil { load(shown) } else { webView.reload() }
    }

    private func askForAddress(note: String? = nil) {
        guard !asking else { return }
        asking = true
        let alert = UIAlertController(
            title: "Connect to your Mac",
            message: note ?? "Enter the address afkterm shows on your Mac. You can change it later in Settings → afkterm.",
            preferredStyle: .alert)
        alert.addTextField { field in
            field.placeholder = "https://your-mac.your-tailnet.ts.net:9443"
            field.keyboardType = .URL
            field.autocapitalizationType = .none
            field.autocorrectionType = .no
            field.text = UserDefaults.standard.string(forKey: ServerAddress.key)
        }
        if shown != nil {
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in self?.asking = false })
        }
        alert.addAction(UIAlertAction(title: "Connect", style: .default) { [weak self, weak alert] _ in
            guard let self else { return }
            self.asking = false
            guard let url = ServerAddress.save(alert?.textFields?.first?.text ?? "") else {
                return self.askForAddress(note: "That doesn't look like a web address. It should start with https://")
            }
            self.load(url)
        })
        top().present(alert, animated: true)
    }

    private func top() -> UIViewController {
        var controller: UIViewController = self
        while let next = controller.presentedViewController { controller = next }
        return controller
    }

    private func isMac(_ url: URL) -> Bool {
        shown.map { ServerAddress.sameOrigin($0, url) } ?? false
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data"].contains(scheme) || isMac(url) || navigationAction.targetFrame?.isMainFrame == false {
            return decisionHandler(.allow)
        }
        // Links to other sites open in Safari.
        UIApplication.shared.open(url)
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed(error)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        problem.isHidden = true
    }

    // iOS can stop the page's process while the app is in the background.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        reload()
    }

    private func failed(_ error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || code == 102 /* frame load interrupted */ { return }
        problem.show(
            title: "Can't reach your Mac",
            detail: "\(error.localizedDescription)\n\nCheck that Tailscale is on and that afkterm is running on the Mac.")
    }

    // MARK: Page requests

    // The point of the app: the page gets the microphone without asking every launch.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let mine = shown.map { $0.host?.lowercased() == origin.host.lowercased() } ?? false
        decisionHandler(mine ? .grant : .prompt)
    }

    // A link that opens a new window (a file, say) opens in a sheet that shares this page's sign-in.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = navigationAction.request.url else { return nil }
        if !isMac(url) && !["blob", "data"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
            return nil
        }
        let sheet = SheetController(configuration: configuration)
        top().present(UINavigationController(rootViewController: sheet), animated: true)
        return sheet.webView
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        top().present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        top().present(alert, animated: true)
    }
}

// Script messages from the page. A separate object, because WebKit holds its
// handlers strongly and the controller shouldn't be kept alive by its own page.
final class MessageHandler: NSObject, WKScriptMessageHandler {
    private let receive: (Any) -> Void
    init(_ receive: @escaping (Any) -> Void) { self.receive = receive }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        receive(message.body)
    }
}

// A page opened in a new window, shown as a sheet with a Done button.
final class SheetController: UIViewController {
    let webView: WKWebView

    init(configuration: WKWebViewConfiguration) {
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func loadView() {
        webView.backgroundColor = WebViewController.background
        webView.isOpaque = false
        view = webView
        navigationItem.rightBarButtonItem = UIBarButtonItem(barButtonSystemItem: .done, target: self, action: #selector(done))
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .action, target: self, action: #selector(share))
    }

    @objc private func done() { dismiss(animated: true) }

    @objc private func share() {
        guard let url = webView.url else { return }
        let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        sheet.popoverPresentationController?.barButtonItem = navigationItem.leftBarButtonItem
        present(sheet, animated: true)
    }
}

// Shown over the page when the Mac can't be reached.
final class ProblemView: UIView {
    var retry: () -> Void = {}
    var change: () -> Void = {}
    private let title = UILabel()
    private let detail = UILabel()

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = WebViewController.background
        title.font = .preferredFont(forTextStyle: .title2)
        title.textColor = .white
        title.textAlignment = .center
        title.numberOfLines = 0
        detail.font = .preferredFont(forTextStyle: .body)
        detail.textColor = UIColor(white: 0.62, alpha: 1)
        detail.textAlignment = .center
        detail.numberOfLines = 0

        var again = UIButton.Configuration.filled()
        again.title = "Try again"
        again.baseBackgroundColor = UIColor(red: 0xD9 / 255, green: 0x77 / 255, blue: 0x57 / 255, alpha: 1)
        again.cornerStyle = .capsule
        let retryButton = UIButton(configuration: again, primaryAction: UIAction { [weak self] _ in self?.retry() })
        var plain = UIButton.Configuration.plain()
        plain.title = "Change address"
        plain.baseForegroundColor = UIColor(white: 0.8, alpha: 1)
        let changeButton = UIButton(configuration: plain, primaryAction: UIAction { [weak self] _ in self?.change() })

        let stack = UIStackView(arrangedSubviews: [title, detail, retryButton, changeButton])
        stack.axis = .vertical
        stack.spacing = 14
        stack.setCustomSpacing(28, after: detail)
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor, constant: -16),
        ])
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    func show(title: String, detail: String) {
        self.title.text = title
        self.detail.text = detail
        isHidden = false
    }
}
