import SwiftUI
import Testing

@testable import Look

#if os(macOS)
  import AppKit
#else
  import UIKit
#endif

/// A control is as large as its target and takes the place of what is drawn.
@MainActor @Suite struct TargetTests {
  private func size(_ view: some View) -> CGSize {
    #if os(macOS)
      NSHostingView(rootView: view).fittingSize
    #else
      UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: 400, height: 400))
    #endif
  }

  private var small: some View { Color.red.frame(width: 20, height: 18) }

  @Test func theRoomIsNotSeen() {
    let button = Button {
    } label: {
      small
    }
    .buttonStyle(RowStyle())
    #expect(size(button.target(least: 44)) == CGSize(width: 20, height: 18))
    #expect(size(button.environment(\.targetSide, 44)) == CGSize(width: 44, height: 44))
    // A line of words keeps its line, and what is wide enough grows in height only.
    let word = Button("A word that is long enough") {}.buttonStyle(RowStyle())
    let line = HStack(alignment: .firstTextBaseline) {
      word
      Text(verbatim: "Beside it")
    }
    let held = HStack(alignment: .firstTextBaseline) {
      word.target(least: 44)
      Text(verbatim: "Beside it")
    }
    #expect(size(line) == size(held))
    #expect(size(word.environment(\.targetSide, 44)).width == size(word).width)
  }

  @Test func aMenuTakesTheRoomOfItsWords() {
    let words = InlineWords(title: "Trips")
    let menu = Menu {
      Text(verbatim: "One")
    } label: {
      words.room(least: 44)
    }
    .buttonStyle(.plain).asDrawn()
    #expect(abs(size(menu).height - size(words).height) < 0.5, "\(size(menu)) \(size(words))")
  }

  #if os(macOS)
    @MainActor private final class Taps { var count = 0 }

    /// Clicks in a window that nobody sees, away from the middle of a button of 20 by 18.
    @Test func aClickBesideASmallButtonIsAClickOnIt() throws {
      let taps = Taps()
      let button = Button {
        taps.count += 1
      } label: {
        small
      }
      .buttonStyle(RowStyle()).target(least: 44)
      let window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: 200, height: 200), styleMask: [.borderless],
        backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.alphaValue = 0
      window.contentView = NSHostingView(rootView: button.frame(width: 200, height: 200))
      window.orderFrontRegardless()
      defer { window.close() }
      window.contentView?.layoutSubtreeIfNeeded()
      window.displayIfNeeded()
      func click(_ x: CGFloat, _ y: CGFloat) throws -> Int {
        let before = taps.count
        for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
          let event = try #require(
            NSEvent.mouseEvent(
              with: kind, location: NSPoint(x: 100 + x, y: 100 + y), modifierFlags: [],
              timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
              context: nil, eventNumber: 1, clickCount: 1, pressure: 1))
          window.sendEvent(event)
          RunLoop.main.run(until: .now.addingTimeInterval(0.02))
        }
        return taps.count - before
      }
      #expect(try click(0, 0) == 1)
      #expect(try click(0, 19) == 1)
      #expect(try click(19, 0) == 1)
      #expect(try click(0, 30) == 0)
      #expect(try click(30, 0) == 0)
    }
  #endif
}
