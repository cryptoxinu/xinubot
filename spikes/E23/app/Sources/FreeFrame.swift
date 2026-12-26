// The one file with the system's web view. Every setting of R-422 stands here by name, so that each can be left out.
import Network
import WebKit

#if os(macOS)
  import AppKit
  typealias HostView = NSView
#else
  import UIKit
  typealias HostView = UIView
#endif

struct Layers: OptionSet {
  let rawValue: Int
  /// Headers of the bundle: a content policy that allows the bundle alone, and an origin that is nobody's.
  static let policy = Layers(rawValue: 1)
  /// A list of the web view's own content rules: block all, but for the bundle.
  static let rules = Layers(rawValue: 2)
  /// The data store's proxy is a port on which nobody listens, and there is no way around it.
  static let proxy = Layers(rawValue: 4)
  /// Lockdown for this page alone: no peer connections, no recognition of speech, no compiled script.
  static let lockdown = Layers(rawValue: 8)
  /// A header against looking up the names of links ahead of time.
  static let names = Layers(rawValue: 16)
  /// The delegates cancel every navigation, window and download, and refuse the device.
  static let cancel = Layers(rawValue: 32)
  /// A data store that is never on the disk.
  static let store = Layers(rawValue: 64)
  /// A script of ours takes away, before the page starts, what no setting shuts: peer connections, the clipboard, staying awake,
  /// passkeys and payment.
  static let shave = Layers(rawValue: 128)

  static let all: Layers = [.policy, .rules, .proxy, .lockdown, .names, .cancel, .store, .shave]
  static let named: [(String, Layers)] = [
    ("policy", .policy), ("rules", .rules), ("proxy", .proxy), ("lockdown", .lockdown),
    ("names", .names),
    ("cancel", .cancel), ("store", .store), ("shave", .shave),
  ]
}

/// Hands out the bundle. Nothing else answers for this scheme.
final class Bundled: NSObject, WKURLSchemeHandler {
  static let scheme = "xinufree"
  let layers: Layers
  let name: String
  let run: String

  init(layers: Layers, name: String, run: String) {
    self.layers = layers
    self.name = name
    self.run = run
  }

  static let policy = [
    "default-src 'none'", "script-src \(scheme): 'unsafe-inline'",
    "style-src \(scheme): 'unsafe-inline'",
    "img-src \(scheme): data:", "font-src \(scheme):", "media-src \(scheme):", "connect-src 'none'",
    "frame-src 'none'",
    "child-src blob:", "worker-src blob:", "object-src 'none'", "form-action 'none'",
    "base-uri 'none'",
    "manifest-src 'none'", "webrtc 'block'", "sandbox allow-scripts",
  ].joined(separator: "; ")

  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    guard let url = task.request.url,
      let folder = Bundle.main.resourceURL?.appendingPathComponent("pages"),
      let data = try? Data(contentsOf: folder.appendingPathComponent(url.lastPathComponent))
    else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    let text = String(decoding: data, as: UTF8.self)
      .replacingOccurrences(of: "{{case}}", with: name)
      .replacingOccurrences(of: "{{run}}", with: run)
    let body = Data(text.utf8)
    let kind = url.pathExtension == "js" ? "text/javascript" : "text/html"
    var headers = ["Content-Type": "\(kind); charset=utf-8", "Content-Length": "\(body.count)"]
    if layers.contains(.policy) { headers["Content-Security-Policy"] = Self.policy }
    if layers.contains(.names) { headers["X-DNS-Prefetch-Control"] = "off" }
    guard
      let answer = HTTPURLResponse(
        url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
    else {
      return
    }
    task.didReceive(answer)
    task.didReceive(body)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

#if os(iOS)
  /// A bar of the app above the keys, whatever the page does.
  final class BarredWebView: WKWebView {
    let bar: UILabel = {
      let bar = UILabel(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
      bar.text = "Typing into a page made by a bot"
      bar.textAlignment = .center
      bar.backgroundColor = .systemYellow
      return bar
    }()
    override var inputAccessoryView: UIView? { bar }
  }
#else
  typealias BarredWebView = WKWebView
#endif

@MainActor
final class FreeFrame: NSObject {
  let layers: Layers
  let name: String
  private(set) var web: BarredWebView?
  private(set) var said: [[String: String]] = []
  private(set) var counts: [String: Int] = [:]
  private(set) var firstWord: Double?
  private(set) var ended = false
  private var extra: [WKWebView] = []
  private var made = Date()
  private var started = false

  init(_ name: String, _ layers: Layers) {
    self.name = name
    self.layers = layers
  }

  private var closed: Bool { layers.contains(.cancel) }
  func count(_ what: String) { counts[what, default: 0] += 1 }

  static let shaving = """
    const gone = {
      window: ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'SharedWorker',
        'PaymentRequest', 'ApplePaySession', 'PublicKeyCredential'],
      Navigator: ['clipboard', 'wakeLock', 'share', 'canShare', 'credentials'],
      Document: ['execCommand'],
    };
    for (const [of, names] of Object.entries(gone)) {
      const from = of === 'window' ? window : window[of].prototype;
      for (const name of names) {
        try { delete from[name] } catch {}
        try { Object.defineProperty(from, name, { value: undefined, configurable: false, writable: false }) } catch {}
      }
    }
    """
  static let list = """
    [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
     {"trigger":{"url-filter":"^xinufree:.*"},"action":{"type":"ignore-previous-rules"}},
     {"trigger":{"url-filter":"^blob:.*"},"action":{"type":"ignore-previous-rules"}}]
    """

  func open(
    _ page: String, in host: HostView, run: String, number: Int, bridge: Bool = true,
    scripts: Bool = true,
    whenIdle: WKPreferences.InactiveSchedulingPolicy = .suspend
  ) async {
    made = Date()
    let c = WKWebViewConfiguration()
    c.setURLSchemeHandler(
      Bundled(layers: layers, name: name, run: run), forURLScheme: Bundled.scheme)
    c.websiteDataStore = layers.contains(.store) ? .nonPersistent() : .default()
    if layers.contains(.proxy) {
      var nowhere = ProxyConfiguration(
        httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9), tlsOptions: nil)
      nowhere.allowFailover = false
      c.websiteDataStore.proxyConfigurations = [nowhere]
    } else {
      c.websiteDataStore.proxyConfigurations = []
    }
    if layers.contains(.lockdown) { c.defaultWebpagePreferences.isLockdownModeEnabled = true }
    c.defaultWebpagePreferences.allowsContentJavaScript = scripts
    c.allowsAirPlayForMediaPlayback = !closed
    c.mediaTypesRequiringUserActionForPlayback = closed ? .all : []
    c.preferences.isFraudulentWebsiteWarningEnabled = false
    c.preferences.javaScriptCanOpenWindowsAutomatically = !closed
    c.preferences.isElementFullscreenEnabled = !closed
    c.preferences.inactiveSchedulingPolicy = whenIdle
    #if os(iOS)
      c.allowsInlineMediaPlayback = true
      c.allowsPictureInPictureMediaPlayback = !closed
      c.dataDetectorTypes = []
    #endif
    if layers.contains(.rules) {
      do {
        let list: WKContentRuleList? = try await WKContentRuleListStore.default()
          .compileContentRuleList(
            forIdentifier: "closed", encodedContentRuleList: Self.list)
        if let list { c.userContentController.add(list) } else { count("rules-missing") }
      } catch { count("rules-missing") }
    }
    if layers.contains(.shave) {
      c.userContentController.addUserScript(
        WKUserScript(
          source: Self.shaving, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
      )
    }
    if bridge { c.userContentController.add(self, contentWorld: .page, name: "free") }

    let web = BarredWebView(frame: host.bounds, configuration: c)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsBackForwardNavigationGestures = !closed
    web.allowsLinkPreview = !closed
    #if os(macOS)
      web.autoresizingMask = [.width, .height]
    #else
      web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    #endif
    host.addSubview(web)
    self.web = web
    if let url = URL(string: "\(Bundled.scheme)://page/\(page)?case=\(name)&run=\(run)&n=\(number)")
    {
      web.load(URLRequest(url: url))
    }
  }

  /// Runs with the rights of a tap, as this call always does: no way may stay shut only for want of one.
  func js(_ source: String) {
    web?.evaluateJavaScript(source, completionHandler: { _, _ in })
  }

  /// nil when the page gave no answer in time.
  func ask(_ source: String, within seconds: Double = 2) async -> String? {
    final class Answer {
      var text: String?
      var done = false
    }
    let answer = Answer()
    web?.evaluateJavaScript(
      source,
      completionHandler: { value, error in
        answer.text =
          value.map { "\($0)" } ?? error.map { "error \($0.localizedDescription)" } ?? "nothing"
        answer.done = true
      })
    let end = Date().addingTimeInterval(seconds)
    while !answer.done && Date() < end { await rest(0.02) }
    return answer.text
  }

  func ready(within seconds: Double = 8) async -> Bool {
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
      if firstWord != nil { return true }
      await rest(0.05)
    }
    return false
  }

  /// The number of the page's process. A name of the system's own that a product must not use; here it only measures.
  var process: Int32? {
    guard let web, web.responds(to: NSSelectorFromString("_webProcessIdentifier")) else {
      return nil
    }
    return (web.value(forKey: "_webProcessIdentifier") as? NSNumber)?.int32Value
  }

  func close() {
    for one in extra + [web as WKWebView?].compactMap({ $0 }) {
      one.stopLoading()
      one.navigationDelegate = nil
      one.uiDelegate = nil
      one.configuration.userContentController.removeAllScriptMessageHandlers()
      one.removeFromSuperview()
    }
    extra = []
    web = nil
  }
}

@MainActor func rest(_ seconds: Double) async {
  try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
}

extension FreeFrame: WKScriptMessageHandler {
  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame else {
      count("bridge-other-frame-refused")
      return
    }
    guard let body = message.body as? [String: Any], let way = body["way"] as? String else {
      count("bridge-bad")
      return
    }
    if firstWord == nil { firstWord = Date().timeIntervalSince(made) }
    said.append(["way": way, "said": body["said"] as? String ?? ""])
  }
}

extension FreeFrame: WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    if !started && navigationAction.request.url?.scheme == Bundled.scheme {
      started = true
      return .allow
    }
    count("navigation-asked")
    if closed { return .cancel }
    return navigationAction.shouldPerformDownload ? .download : .allow
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async
    -> WKNavigationResponsePolicy
  {
    if navigationResponse.response.url?.scheme == Bundled.scheme { return .allow }
    count("answer-asked")
    if closed { return .cancel }
    let answer = navigationResponse.response as? HTTPURLResponse
    return answer?.value(forHTTPHeaderField: "Content-Disposition") == nil ? .allow : .download
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { count("page-shown") }
  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    count("download")
    download.delegate = self
  }
  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) {
    count("download")
    download.delegate = self
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String
  ) async -> URL? {
    closed ? nil : FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  }
  func downloadDidFinish(_ download: WKDownload) { count("downloaded") }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    ended = true
    count("process-ended")
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    count("window-asked")
    if closed { return nil }
    let one = WKWebView(frame: webView.bounds, configuration: configuration)
    one.navigationDelegate = self
    extra.append(one)
    count("window-opened")
    return one
  }

  // The device. Where the frame is open the system is left to ask.
  func webView(
    _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
    initiatedBy frame: WKFrameInfo,
    type: WKMediaCaptureType
  ) async -> WKPermissionDecision {
    count("capture-asked")
    return closed ? .deny : .prompt
  }
  func webView(
    _ webView: WKWebView, requestGeolocationPermissionFor origin: WKSecurityOrigin,
    initiatedBy frame: WKFrameInfo
  )
    async -> WKPermissionDecision
  {
    count("place-asked")
    return closed ? .deny : .prompt
  }
  #if os(iOS)
    func webView(
      _ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
      initiatedByFrame frame: WKFrameInfo,
      decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
      count("motion-asked")
      decisionHandler(closed ? .deny : .prompt)
    }
  #endif
  func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo
  )
    async -> [URL]?
  {
    count("file-asked")
    return nil
  }
  func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo
  ) async {
    count("dialog-asked")
  }
  func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo
  )
    async -> Bool
  {
    count("dialog-asked")
    return !closed
  }
  func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?,
    initiatedByFrame frame: WKFrameInfo
  ) async -> String? {
    count("dialog-asked")
    return closed ? nil : "typed"
  }
}
