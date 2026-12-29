import Network
import SwiftUI
import WebKit

/// Only an independently verified release of that system may turn this on.
public enum FreeRelease {
  #if os(macOS) && XINU_FREE_MAC_VERIFIED
    public static let enabled = true
  #elseif os(iOS) && XINU_FREE_PHONE_VERIFIED
    public static let enabled = true
  #else
    public static let enabled = false
  #endif
}

private final class PageFiles: NSObject, WKURLSchemeHandler {
  static let origin = "xinufree://page/"
  static let main = origin + "frame.html"
  static let policy = [
    "default-src 'none'", "script-src xinufree:", "style-src 'unsafe-inline'",
    "img-src 'none'", "font-src 'none'", "media-src 'none'", "connect-src 'none'",
    "frame-src 'none'", "child-src blob:", "worker-src blob:", "object-src 'none'",
    "form-action 'none'", "base-uri 'none'", "manifest-src 'none'", "webrtc 'block'",
    "sandbox allow-scripts",
  ].joined(separator: "; ")

  func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
    guard let url = task.request.url, task.request.httpMethod == "GET",
      [Self.main, Self.origin + "frame.js"].contains(url.absoluteString),
      let file = Bundle.module.url(
        forResource: url.lastPathComponent, withExtension: nil, subdirectory: "Free"),
      let body = try? Data(contentsOf: file)
    else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    let mime = url.pathExtension == "js" ? "text/javascript" : "text/html"
    let headers = [
      "Content-Type": mime + "; charset=utf-8", "Content-Length": String(body.count),
      "Content-Security-Policy": Self.policy, "X-DNS-Prefetch-Control": "off",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    ]
    guard
      let answer = HTTPURLResponse(
        url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
    else {
      task.didFailWithError(URLError(.badServerResponse))
      return
    }
    task.didReceive(answer)
    task.didReceive(body)
    task.didFinish()
  }
  func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}

public enum PageEnd: Sendable, Equatable { case away, loop, memory, unavailable }

/// The only web view. The script, state and palette cross as arguments, never as source text of the frame.
@MainActor @Observable public final class PageProcess: NSObject {
  public private(set) var end: PageEnd?
  public private(set) var loops = 0
  fileprivate var web: WKWebView?
  @ObservationIgnored private var watch: Task<Void, Never>?
  @ObservationIgnored private var last = ContinuousClock.now
  @ObservationIgnored private var started = false
  @ObservationIgnored private var frozen = false
  @ObservationIgnored private var input: [String: Any] = [:]
  @ObservationIgnored private var receive: ((Data) -> Void)?
  @ObservationIgnored private var touched: (() -> Void)?
  @ObservationIgnored private var generation = 0
  @ObservationIgnored private var pressure: (any DispatchSourceMemoryPressure)?

  public override init() { super.init() }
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

  public func begin(
    source: String, state: Data, look: [String: Double], touched: @escaping () -> Void,
    receive: @escaping (Data) -> Void
  ) async {
    guard FreeRelease.enabled, web == nil else { return }
    generation += 1
    let current = generation
    end = nil
    do {
      let rules: WKContentRuleList? = try await WKContentRuleListStore.default()
        .compileContentRuleList(
          forIdentifier: "xinufree", encodedContentRuleList: Self.list)
      guard current == generation, !Task.isCancelled else { return }
      guard let rules, let url = URL(string: PageFiles.main) else {
        stop(.unavailable)
        return
      }
      let c = WKWebViewConfiguration()
      c.setURLSchemeHandler(PageFiles(), forURLScheme: "xinufree")
      c.websiteDataStore = .nonPersistent()
      var nowhere = ProxyConfiguration(
        httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9), tlsOptions: nil)
      nowhere.allowFailover = false
      c.websiteDataStore.proxyConfigurations = [nowhere]
      c.defaultWebpagePreferences.isLockdownModeEnabled = true
      c.defaultWebpagePreferences.allowsContentJavaScript = true
      c.allowsAirPlayForMediaPlayback = false
      c.mediaTypesRequiringUserActionForPlayback = .all
      c.preferences.isFraudulentWebsiteWarningEnabled = false
      c.preferences.javaScriptCanOpenWindowsAutomatically = false
      c.preferences.isElementFullscreenEnabled = false
      c.preferences.inactiveSchedulingPolicy = .suspend
      #if os(iOS)
        c.allowsPictureInPictureMediaPlayback = false
        c.dataDetectorTypes = []
      #endif
      c.userContentController.add(rules)
      c.userContentController.addUserScript(
        WKUserScript(
          source: Self.shaving, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page)
      )
      c.userContentController.add(self, contentWorld: .page, name: "free")
      let page = WKWebView(frame: .zero, configuration: c)
      page.navigationDelegate = self
      page.uiDelegate = self
      page.allowsBackForwardNavigationGestures = false
      page.allowsLinkPreview = false
      input = [
        "source": source, "state": try JSONSerialization.jsonObject(with: state), "look": look,
      ]
      self.receive = receive
      self.touched = touched
      web = page
      started = false
      frozen = false
      last = .now
      page.load(URLRequest(url: url))
      let warning = DispatchSource.makeMemoryPressureSource(
        eventMask: [.warning, .critical], queue: .main)
      warning.setEventHandler { [weak self] in MainActor.assumeIsolated { self?.stop(.memory) } }
      warning.resume()
      pressure = warning
      watch = Task { [weak self] in
        while !Task.isCancelled {
          do { try await Task.sleep(for: .seconds(1)) } catch { return }
          guard let self, let web = self.web else { return }
          if self.last.duration(to: .now) >= .seconds(5) {
            self.stop(.loop)
            return
          }
          #if os(macOS)
            if let window = web.window, !window.occlusionState.contains(.visible) {
              self.stop(.away)
              return
            }
          #endif
          web.evaluateJavaScript("window.pageAlive?.()", completionHandler: nil)
        }
      }
    } catch { if current == generation { stop(.unavailable) } }
  }

  public func block(_ value: Bool) {
    frozen = value
    web?.evaluateJavaScript(
      value ? "window.pausePage(true)" : "window.pausePage(false)", completionHandler: nil)
  }
  public func update(_ data: Data) {
    guard let state = try? JSONSerialization.jsonObject(with: data) else { return }
    web?.callAsyncJavaScript(
      "window.pageState(state)", arguments: ["state": state], in: nil, in: .page,
      completionHandler: nil)
  }

  public func restart() {
    guard web == nil else { return }
    end = nil
  }

  public func stop(_ why: PageEnd) {
    guard end == nil else { return }
    generation += 1
    watch?.cancel()
    watch = nil
    pressure?.cancel()
    pressure = nil
    if why == .loop { loops += 1 }
    web?.evaluateJavaScript("window.finishPage?.()", completionHandler: nil)
    web?.configuration.userContentController.removeScriptMessageHandler(
      forName: "free", contentWorld: .page)
    web?.stopLoading()
    web = nil
    input = [:]
    receive = nil
    touched = nil
    end = why
  }
}

extension PageProcess: WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
  public func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard let web, message.webView === web, message.frameInfo.isMainFrame,
      let text = message.body as? String,
      text.utf8.count <= 68 * 1024
    else { return }
    switch text {
    case "\"ready\"":
      guard !input.isEmpty else { return }
      web.callAsyncJavaScript(
        "window.startPage(source,state,look)", arguments: input, in: nil, in: .page
      ) { [weak self, weak web] result in
        if case .failure = result, web != nil, self?.web === web { self?.stop(.unavailable) }
      }
      input = [:]
    case "\"alive\"": last = .now
    case "\"loop\"": stop(.loop)
    case "\"touched\"": if !frozen { touched?() }
    default: if !frozen { receive?(Data(text.utf8)) }
    }
  }

  public func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async
    -> WKNavigationActionPolicy
  {
    guard !started, action.request.url?.absoluteString == PageFiles.main,
      action.targetFrame?.isMainFrame == true, !action.shouldPerformDownload
    else { return .cancel }
    started = true
    return .allow
  }
  public func webView(_ webView: WKWebView, decidePolicyFor reply: WKNavigationResponse) async
    -> WKNavigationResponsePolicy
  {
    reply.isForMainFrame && reply.canShowMIMEType
      && reply.response.url?.absoluteString == PageFiles.main ? .allow : .cancel
  }
  public func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    if web === webView { stop(.memory) }
  }
  public func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? { nil }
  public func webView(
    _ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin,
    initiatedBy frame: WKFrameInfo,
    type: WKMediaCaptureType
  ) async -> WKPermissionDecision {
    return .deny
  }
  public func webView(
    _ webView: WKWebView, requestGeolocationPermissionFor origin: WKSecurityOrigin,
    initiatedBy frame: WKFrameInfo
  )
    async -> WKPermissionDecision
  {
    return .deny
  }
  #if os(iOS)
    public func webView(
      _ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin,
      initiatedByFrame frame: WKFrameInfo,
      decisionHandler: @escaping @MainActor @Sendable (WKPermissionDecision) -> Void
    ) {
      decisionHandler(.deny)
    }
  #endif
  public func webView(
    _ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo
  )
    async -> [URL]?
  {
    return nil
  }
  public func webView(
    _ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo
  ) async {
  }
  public func webView(
    _ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo
  )
    async -> Bool
  {
    return false
  }
  public func webView(
    _ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
    defaultText: String?,
    initiatedByFrame frame: WKFrameInfo
  ) async -> String? {
    return nil
  }
}

public struct FreeSurface: View {
  let process: PageProcess
  public init(_ process: PageProcess) { self.process = process }
  public var body: some View {
    if let web = process.web { Surface(web: web) }
  }
}
#if os(macOS)
  private struct Surface: NSViewRepresentable {
    let web: WKWebView
    func makeNSView(context: Context) -> WKWebView { web }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
  }
#else
  private struct Surface: UIViewRepresentable {
    let web: WKWebView
    func makeUIView(context: Context) -> WKWebView { web }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
  }
#endif
