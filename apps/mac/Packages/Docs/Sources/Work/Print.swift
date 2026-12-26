import AppKit
import DocsAsk
import Foundation
import WebKit

/// `print.pdf`: a page of HTML on paper of A4 with every load refused and no script.
@MainActor
func printed(_ step: Step) throws {
  let html = try String(contentsOf: step.file(0), encoding: .utf8)
  let rules = step.out.appending(path: "rules", directoryHint: .isDirectory)
  defer { try? FileManager.default.removeItem(at: rules) }
  NSApplication.shared.setActivationPolicy(.prohibited)
  let printer = Printer(html: html, target: step.out.appending(path: "print.pdf"))
  printer.start(rules: rules)
  let last = Date(timeIntervalSinceNow: Printer.patience)
  while printer.end == nil, Date() < last {
    RunLoop.main.run(mode: .default, before: Date(timeIntervalSinceNow: 0.05))
  }
  guard printer.end == .done else { throw printer.end ?? .notPrinted }
  try step.ready()
}

@MainActor
private final class Printer: NSObject, WKNavigationDelegate {
  static let patience: TimeInterval = 40
  private static let paper = NSSize(width: 595.28, height: 841.89)
  private static let margin: CGFloat = 56

  private let html: String
  private let target: URL
  private var window: NSWindow?
  private var view: WKWebView?
  private(set) var end: DocsEnd?

  init(html: String, target: URL) {
    self.html = html
    self.target = target
  }

  func start(rules folder: URL) {
    let rule = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}}]"#
    guard let store = WKContentRuleListStore(url: folder) else { return over(.broken) }
    store.compileContentRuleList(forIdentifier: "nothing", encodedContentRuleList: rule) {
      list, _ in
      // Without the rules nothing is printed.
      MainActor.assumeIsolated {
        if let list { self.load(list) } else { self.over(.broken) }
      }
    }
  }

  private func load(_ rules: WKContentRuleList) {
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    setup.defaultWebpagePreferences.allowsContentJavaScript = false
    setup.userContentController.add(rules)
    let frame = NSRect(origin: .zero, size: Self.paper)
    let view = WKWebView(frame: frame, configuration: setup)
    view.navigationDelegate = self
    // It is never shown: a view without a window has no way to print.
    let window = NSWindow(
      contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = view
    (self.view, self.window) = (view, window)
    view.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    guard let view, let window else { return }
    let info = NSPrintInfo()
    info.paperSize = Self.paper
    (info.topMargin, info.bottomMargin) = (Self.margin, Self.margin)
    (info.leftMargin, info.rightMargin) = (Self.margin, Self.margin)
    (info.isHorizontallyCentered, info.isVerticallyCentered) = (false, false)
    info.jobDisposition = .save
    info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = target
    let work = view.printOperation(with: info)
    (work.showsPrintPanel, work.showsProgressPanel) = (false, false)
    work.view?.frame = NSRect(origin: .zero, size: Self.paper)
    work.runModal(
      for: window, delegate: self,
      didRun: #selector(didPrint(_:success:contextInfo:)), contextInfo: nil)
  }
  func webView(_ view: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
    over(.notPrinted)
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: any Error
  ) { over(.notPrinted) }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { over(.broken) }

  /// It is said on the thread that has printed, which is not the main one.
  @objc nonisolated func didPrint(
    _ work: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?
  ) {
    DispatchQueue.main.async { self.over(success ? .done : .notPrinted) }
  }

  private func over(_ end: DocsEnd) { if self.end == nil { self.end = end } }
}
