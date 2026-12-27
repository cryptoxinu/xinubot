#if os(macOS)
  import AppKit
  import SwiftUI

  /// A window that nobody sees, and what VoiceOver would read in it.
  @MainActor final class Heard {
    private let window: NSWindow
    private let host: NSView

    init(_ view: some View) {
      host = NSHostingView(rootView: view.frame(width: 400))
      window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: 400, height: 700),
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

    deinit { MainActor.assumeIsolated { window.close() } }

    /// In the order in which they are read.
    var words: [String] { elements.map(\.words).filter { !$0.isEmpty } }
    /// Everything that is there, also what has no words, for the message of a test that misses some.
    var all: [String] { elements.map { "\($0.role): \($0.words)" } }

    private var elements: [(role: String, words: String)] {
      var found: [(role: String, words: String)] = []
      func walk(_ element: AnyObject) {
        func get(_ name: String) -> Any? {
          let read = Selector((name))
          return element.responds(to: read)
            ? element.perform(read)?.takeUnretainedValue() : nil
        }
        func text(_ names: String...) -> String {
          names.compactMap { get($0) }
            .compactMap { $0 as? String ?? ($0 as? NSAttributedString)?.string }
            .filter { !$0.isEmpty }.joined(separator: " | ")
        }
        let words = text("accessibilityLabel", "accessibilityValue")
        // The word of a menu is its title.
        found.append(
          (text("accessibilityRole"), words.isEmpty ? text("accessibilityTitle") : words))
        for child in get("accessibilityChildren") as? [AnyObject] ?? [] { walk(child) }
      }
      walk(host)
      return found
    }
  }
#endif
