#if os(macOS)
  import AppKit
  import SwiftUI

  /// A window that nobody sees, with a page in it. What is on the page is found and pressed as VoiceOver does it. Every test
  /// that presses something uses this one; `Heard` reads the words in it.
  @MainActor final class PageWindow {
    private let window: NSWindow

    /// `height`: nil for a view that is as tall as what it holds.
    init(_ page: some View, width: CGFloat = 393, height: CGFloat? = 1_400) {
      let host = NSHostingView(rootView: page.frame(width: width, height: height))
      window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: width, height: height ?? 1_400),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.alphaValue = 0
      window.contentView = host
      window.orderFrontRegardless()
      host.layoutSubtreeIfNeeded()
      // SwiftUI makes its tree for assistive technology only where one asks for it.
      let set = Selector(("accessibilitySetValue:forAttribute:"))
      NSApplication.shared.perform(set, with: true as NSNumber, with: "AXEnhancedUserInterface")
      RunLoop.main.run(until: .now.addingTimeInterval(0.2))
    }

    deinit {
      MainActor.assumeIsolated {
        if let sheet = window.attachedSheet { window.endSheet(sheet) }
        window.close()
      }
    }

    /// What VoiceOver starts from.
    var root: NSView? { window.contentView }

    /// The elements of SwiftUI answer as the protocol says, and do not say that they are of it. A plain cast finds none.
    private static func element(_ one: Any) -> (any NSAccessibilityProtocol)? {
      let one = one as AnyObject
      let asks = [
        "accessibilityIdentifier", "accessibilityLabel", "accessibilityTitle",
        "accessibilityChildren", "accessibilityPerformPress", "accessibilityFrame",
      ]
      guard asks.allSatisfy({ one.responds(to: NSSelectorFromString($0)) }) else { return nil }
      return unsafeBitCast(one, to: (any NSAccessibilityProtocol).self)
    }

    private static func first(
      in view: NSView?, where fits: (any NSAccessibilityProtocol) -> Bool
    ) -> (any NSAccessibilityProtocol)? {
      func look(_ all: [Any]) -> (any NSAccessibilityProtocol)? {
        for one in all.compactMap(element) {
          if fits(one) { return one }
          if let inside = look(one.accessibilityChildren() ?? []) { return inside }
        }
        return nil
      }
      return look(view?.accessibilityChildren() ?? [])
    }

    func find(_ id: String) -> (any NSAccessibilityProtocol)? {
      Self.first(in: root) { $0.accessibilityIdentifier() == id }
    }

    /// The button with this word in the question that lies over the page.
    func answer(_ word: String) -> (any NSAccessibilityProtocol)? {
      Self.first(in: window.attachedSheet?.contentView) {
        $0.accessibilityLabel() == word || $0.accessibilityTitle() == word
      }
    }
  }
#endif
