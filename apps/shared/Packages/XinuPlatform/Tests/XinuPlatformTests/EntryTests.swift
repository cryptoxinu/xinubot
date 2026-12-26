#if os(iOS)
  import Observation
  import SwiftUI
  import Testing
  import UIKit

  @testable import XinuCompat

  @MainActor @Observable private final class Page {
    var text = ""
    var turn = 0
    /// What the screen around the field was last drawn with, as its Send button and its hint are.
    @ObservationIgnored var drawn = ""

    func note() { drawn = text }
  }

  private struct Screen: View {
    @Bindable var page: Page

    var body: some View {
      let _ = page.note()
      Text("Turn \(page.turn)")
      EntryView(text: $page.text, label: "Turn \(page.turn)", onChange: { _ in }, onSubmit: {})
    }
  }

  @MainActor struct EntryTests {
    private func entry(in view: UIView) -> EntryTextView? {
      view as? EntryTextView ?? view.subviews.lazy.compactMap { entry(in: $0) }.first
    }

    /// The bot writes while the owner types: with every key a change of the screen is still waiting to be drawn.
    @Test func aKeyStaysWhileTheScreenChanges() async throws {
      let page = Page()
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
      window.rootViewController = UIHostingController(rootView: Screen(page: page))
      window.isHidden = false
      window.layoutIfNeeded()
      let entry = try #require(entry(in: window))
      for turn in 1...9 {
        withAnimation { page.turn = turn }
        entry.insertText("\(turn)")
      }
      #expect(entry.text == "123456789")
      #expect(page.text == "123456789")
      for _ in 0..<100 where page.drawn != page.text {
        window.layoutIfNeeded()
        await Task.yield()
      }
      #expect(page.drawn == "123456789")
      // What is changed from outside still comes in, as after Send.
      page.text = ""
      for _ in 0..<100 where !entry.text.isEmpty {
        window.layoutIfNeeded()
        await Task.yield()
      }
      #expect(entry.text.isEmpty)
    }
  }
#endif
