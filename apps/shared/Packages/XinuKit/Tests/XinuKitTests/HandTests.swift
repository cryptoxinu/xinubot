import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

#if os(macOS)
  import AppKit
#endif

/// What a finger, a key and a voice reach.
@MainActor @Suite struct HandTests {
  /// A scroll that begins on a slider is a scroll to its end.
  @Test func aScrollChangesNoSlider() {
    let isTouch = Size.target == Size.touch
    let down = Pull.undecided.next(CGSize(width: 4, height: 11))
    #expect(down == (isTouch ? .other : .sideways))
    if isTouch { #expect(down.next(CGSize(width: 90, height: 11)) == .other) }
    let along = Pull.undecided.next(CGSize(width: -11, height: 4))
    #expect(along == .sideways)
    #expect(along.next(CGSize(width: -11, height: 200)) == .sideways)
  }

  #if os(macOS)
    /// What the system reads of a view, in its order: the role and the words of each part.
    static func read(_ view: some View, width: CGFloat) -> [(role: String, words: String)] {
      let host = NSHostingView(rootView: view.frame(width: width))
      let window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: width, height: 900),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.alphaValue = 0
      window.contentView = host
      defer { window.close() }
      window.orderFrontRegardless()
      host.layoutSubtreeIfNeeded()
      // SwiftUI makes its tree for assistive technology only where one asks for it.
      let set = Selector(("accessibilitySetValue:forAttribute:"))
      NSApplication.shared.perform(set, with: true as NSNumber, with: "AXEnhancedUserInterface")
      RunLoop.main.run(until: .now.addingTimeInterval(0.2))
      var found: [(String, String)] = []
      func walk(_ element: AnyObject) {
        func get(_ name: String) -> Any? {
          let read = Selector((name))
          return element.responds(to: read)
            ? element.perform(read)?.takeUnretainedValue() : nil
        }
        let words = [get("accessibilityLabel"), get("accessibilityValue")]
          .compactMap { $0 as? String }.filter { !$0.isEmpty }.joined(separator: " | ")
        if !words.isEmpty { found.append((get("accessibilityRole") as? String ?? "", words)) }
        for child in get("accessibilityChildren") as? [AnyObject] ?? [] { walk(child) }
      }
      walk(host)
      return found
    }

    @Test func aRowOfATableIsAButtonAndItsCellsSayTheirColumn() throws {
      let view = try TrustTests.view(
        """
        {"type":"table","id":"t","title":"Flights","total":["cost"],
         "columns":[{"key":"n","title":"Name"},{"key":"cost","title":"Cost","kind":"money","unit":"EUR"}],
         "rows":[{"id":"a","action":"o","cells":{"n":"Larkwing","cost":212}},
          {"id":"b","cells":{"n":"Marlin"}}]}
        """, #","actions":[{"id":"o","label":"Open the flight","does":{"ask":"x"}}]"#)
      let read = Self.read(
        KitPage(KitModel(view), bot: .app) { _ in }.drawnStill(at: .now), width: 620)
      let said = read.map { "\($0.role) \($0.words)" }
      #expect(
        read.contains { $0.role == "AXButton" && $0.words.contains("Larkwing") }, "\(said)")
      #expect(!read.contains { $0.role == "AXButton" && $0.words.contains("Marlin") })
      for cell in ["Cost: 212 EUR", "Cost: not known"] {
        #expect(read.contains { $0.words.contains(cell) }, "\(said)")
      }
    }
  #endif
}
