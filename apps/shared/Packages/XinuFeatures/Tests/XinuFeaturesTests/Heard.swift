#if os(macOS)
  import AppKit
  import SwiftUI

  /// What VoiceOver would read in a view, in a window that nobody sees.
  @MainActor final class Heard {
    private let page: PageWindow

    init(_ view: some View) { page = PageWindow(view, width: 400, height: nil) }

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
      if let root = page.root { walk(root) }
      return found
    }
  }
#endif
