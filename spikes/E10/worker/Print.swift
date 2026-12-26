import AppKit
import Foundation
import WebKit

/// Makes a PDF of a page of text with every load refused. `open` leaves that out, as the control of the test.
@MainActor
final class Printer: NSObject, WKNavigationDelegate {
  private let html: String
  private let target: URL
  private let isOpen: Bool
  private var window: NSWindow?
  private var view: WKWebView?
  private var end: ((Error?) -> Void)?

  init(html: String, target: URL, isOpen: Bool) {
    self.html = html
    self.target = target
    self.isOpen = isOpen
  }

  func start(rules folder: URL, end: @escaping (Error?) -> Void) {
    self.end = end
    if isOpen {
      load(nil)
      return
    }
    let rule = #"[{"trigger":{"url-filter":".*"},"action":{"type":"block"}}]"#
    guard let store = WKContentRuleListStore(url: folder) else {
      end(Fault("no store for the rules"))
      return
    }
    store.compileContentRuleList(forIdentifier: "nothing", encodedContentRuleList: rule) {
      [weak self] list, error in
      MainActor.assumeIsolated {
        guard let list else {
          self?.finish(error ?? Fault("the rules were not taken"))
          return
        }
        self?.load(list)
      }
    }
  }

  private func load(_ rules: WKContentRuleList?) {
    let setup = WKWebViewConfiguration()
    setup.websiteDataStore = .nonPersistent()
    setup.defaultWebpagePreferences.allowsContentJavaScript = isOpen
    if let rules { setup.userContentController.add(rules) }
    let frame = NSRect(x: 0, y: 0, width: 595, height: 842)
    let view = WKWebView(frame: frame, configuration: setup)
    view.navigationDelegate = self
    let window = NSWindow(
      contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = view
    self.view = view
    self.window = window
    view.loadHTMLString(html, baseURL: nil)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // What the page asks for in the open control needs a moment to go out.
    DispatchQueue.main.asyncAfter(deadline: .now() + (isOpen ? 2 : 0.1)) { [weak self] in
      MainActor.assumeIsolated { self?.printed() }
    }
  }
  func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error
  ) { finish(error) }
  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { finish(error) }
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    finish(Fault("the process of the page ended"))
  }

  private func printed() {
    guard let view, let window else { return }
    let info = NSPrintInfo()
    info.paperSize = NSSize(width: 595.28, height: 841.89)
    info.topMargin = 56
    info.bottomMargin = 56
    info.leftMargin = 56
    info.rightMargin = 56
    info.horizontalPagination = .automatic
    info.verticalPagination = .automatic
    info.isHorizontallyCentered = false
    info.isVerticallyCentered = false
    info.jobDisposition = .save
    info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = target
    let work = view.printOperation(with: info)
    work.showsPrintPanel = false
    work.showsProgressPanel = false
    work.view?.frame = NSRect(x: 0, y: 0, width: 595.28, height: 841.89)
    work.runModal(
      for: window, delegate: self,
      didRun: #selector(didPrint(_:success:contextInfo:)), contextInfo: nil)
  }
  @objc func didPrint(
    _ work: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?
  ) { finish(success ? nil : Fault("the printing failed")) }

  private func finish(_ error: Error?) {
    end?(error)
    end = nil
  }
}

@MainActor
func printing(html: String, to target: URL, rules: URL, isOpen: Bool) -> Error? {
  let app = NSApplication.shared
  app.setActivationPolicy(.prohibited)
  let printer = Printer(html: html, target: target, isOpen: isOpen)
  var ended = false
  var fault: Error?
  printer.start(rules: rules) { error in
    fault = error
    ended = true
  }
  let last = Date().addingTimeInterval(40)
  while !ended && Date() < last {
    RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.05))
  }
  return ended ? fault : Fault("no end within 40 seconds")
}
