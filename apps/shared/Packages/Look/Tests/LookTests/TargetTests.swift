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

  @Test func onlyThePillGetsTheControlGap() {
    for font in [Letters.note, Letters.lead.medium, Letters.sentence] {
      let gap: CGFloat = 20
      let row = Sentence(gap: gap) {
        Sentence.words("up to").font(font)
        small
      }
      let expected =
        size(Text(verbatim: "up to").font(font).fixedSize()).width + gap + size(small).width
      // Separate words can each round up to a pixel.
      #expect(abs(size(row.fixedSize()).width - expected) <= 2)
    }
  }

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
    // The window takes whole pixels, and a sum of parts may be a hair above one.
    #expect(size(line).width == size(held).width)
    #expect(abs(size(line).height - size(held).height) < 0.5)
    #expect(size(word.environment(\.targetSide, 44)).width == size(word).width)
  }

  /// A stack or a grid asks how wide a part would be with all the room there is, and shares the width by the answer.
  @Test func aButtonThatFillsItsWidthLeavesRoomForItsNeighbour() {
    let name = Button {
    } label: {
      Text(verbatim: String(repeating: "W", count: 80)).frame(maxWidth: .infinity)
    }
    .buttonStyle(RowStyle()).target(least: 44)
    let grid = Grid(horizontalSpacing: 0) {
      GridRow {
        name
        Color.red.frame(width: 250, height: 10)
      }
    }
    let renderer = ImageRenderer(content: grid)
    renderer.proposedSize = ProposedViewSize(width: 400, height: nil)
    var width: CGFloat = 0
    renderer.render { size, _ in width = size.width }
    #expect(width == 400)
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
