#if os(macOS)
  import AppKit
  import SwiftUI
  import Testing

  @testable import Look

  /// The style of a tile on real events, whose times are chosen here. All of one press reach it in the same moment, as
  /// in an app that was busy meanwhile.
  @MainActor @Suite(.serialized) struct HoldTests {
    @MainActor private final class Told { var words: [String] = [] }

    private func press(for time: TimeInterval, dragged: CGFloat = 0) async throws -> [String] {
      let told = Told()
      let tile = Button("Lamp") { told.words.append("acts") }
        .buttonStyle(HoldStyle { told.words.append("opens") })
        .frame(width: 200, height: 200).background(.white).contentShape(.rect)
      _ = NSApplication.shared
      let window = NSWindow(
        contentRect: CGRect(x: 0, y: 0, width: 200, height: 200), styleMask: [.titled],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      let page = NSHostingView(rootView: tile)
      window.contentView = page
      window.orderFrontRegardless()
      defer { window.close() }
      page.layoutSubtreeIfNeeded()
      try await Task.sleep(for: .milliseconds(200))

      let up = ProcessInfo.processInfo.systemUptime
      func send(_ type: NSEvent.EventType, _ at: TimeInterval, _ x: CGFloat) throws {
        window.sendEvent(
          try #require(
            NSEvent.mouseEvent(
              with: type, location: CGPoint(x: 100 + x, y: 100), modifierFlags: [], timestamp: at,
              windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
              pressure: type == .leftMouseUp ? 0 : 1)))
      }
      try send(.leftMouseDown, up - time, 0)
      if dragged != 0 { try send(.leftMouseDragged, up - time / 2, dragged) }
      try send(.leftMouseUp, up, dragged)
      try await Task.sleep(for: .seconds(1))
      return told.words
    }

    @Test func aTapActs() async throws { #expect(try await press(for: 0.1) == ["acts"]) }

    @Test func aHoldThatIsHeardOfLateNeverActs() async throws {
      #expect(try await press(for: 0.8) == ["opens"])
    }

    @Test func aPressThatMovesAwayDoesNothing() async throws {
      #expect(try await press(for: 0.1, dragged: 60) == [])
      #expect(try await press(for: 0.8, dragged: 60) == [])
    }
  }
#endif
