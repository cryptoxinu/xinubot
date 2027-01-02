import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// What a finger changes, and what goes out for it.
@MainActor @Suite struct StateTests {
  private func tapped(_ drawn: Drawn, _ id: String, _ model: KitModel) throws -> [KitOutgoing] {
    let action = try #require(drawn.view.actions?.first { $0.id == id })
    let box = Box()
    model.tap(action, row: nil) { box.all.append($0) }
    return box.all
  }

  @MainActor private final class Box { var all: [KitOutgoing] = [] }

  @Test func aLocalTapSendsNothing() throws {
    let picks = Drawn.id(1)
    let model = picks.model()
    #expect(try tapped(picks, "by_gain", model).isEmpty)
    let list = try #require(model.view.block("five"))
    #expect(model.parts(of: list, in: .page, Drawn.clock)[0].rows.map(\.index) == [0, 1, 2, 3, 4])
    #expect(model.state["five:sort"] == .string("-gain"))
  }

  @Test func askSendsTheActAndWhatStandsInTheControls() throws {
    let pumps = Drawn.id(8)
    let model = pumps.model()
    model.set("w_quiet", to: .number(90))
    guard case .ask(let act) = try tapped(pumps, "date", model).first else {
      Issue.record("nothing was asked")
      return
    }
    #expect(act.action == "date")
    #expect(act.rev == pumps.view.rev)
    #expect(act.values["w_quiet"]?.double == 90)
    #expect(act.values["w_price"]?.double == 78)
  }

  /// The score, the order and the first line move together when a slider moves.
  @Test func aSliderWeighsAnew() throws {
    let model = Drawn.id(8).model()
    let table = try #require(model.view.block("pumps"))
    let before = model.parts(of: table, in: .page, Drawn.clock)[0].rows.map(\.index)
    model.set("w_price", to: .number(100))
    model.set("w_quiet", to: .number(0))
    model.set("w_run", to: .number(0))
    let after = try #require(model.view.block("pumps"))
    let order = model.parts(of: after, in: .page, Drawn.clock)[0].rows.map(\.index)
    #expect(order != before)
    #expect(order.first == 3)
    guard case .stat(let best) = model.view.block("best") else { return }
    #expect(best.value.words(Drawn.clock) == "Volta M")
  }

  @Test func aDayOfTheStripIsTheDayOfTheHours() throws {
    let model = Drawn.id(2).model()
    model.choose("2027-03-12")
    for id in ["week", "day"] {
      guard case .calendar(let calendar) = model.view.block(id) else {
        Issue.record("no calendar \(id)")
        continue
      }
      #expect(calendar.day == "2027-03-12")
    }
    let day = try #require(model.view.block("day"))
    #expect(model.view.rows(of: day, state: model.standing)?.count == 2)
  }

  @Test func aQuizSaysWhereItStands() throws {
    let drawn = Drawn.all.first { $0.view.id.hasSuffix("10") } ?? Drawn.id(10)
    let model = drawn.model()
    guard case .choice(let quiz) = model.view.block("ask") else {
      Issue.record("no quiz")
      return
    }
    model.move(to: Rules.answered(quiz, state: model.state, option: 1))
    let stands = Rules.quiz(quiz, state: model.state)
    #expect(stands.place == 1)
    #expect(stands.toRepeat == 1)
  }

  /// `view.owner_words`: the age is the clock minus the one time that the head shows, in every place, an hour later too.
  @Test(arguments: [(29, "29 minutes old"), (89, "1 hour old"), (60 * 50, "2 days old")])
  func theAgeComesFromTheStamp(minutes: Int, words: String) throws {
    let stamp = try #require(Drawn.id(1).view.asOf)
    #expect(Rules.sayAge(now: stamp + minutes * 60_000, asOf: stamp) == words)
  }

  /// No word of the validator is among those the kit draws for a part that is missing.
  @Test func aPartThatIsMissingIsSaidInWords() {
    for words in [KitWords.isChecking("Ledger"), KitWords.notChecked] {
      #expect(words.firstMatch(of: /[_\/\[\]{}]|[0-9]/) == nil)
    }
  }
}

#if os(macOS)
  /// A revision of a view may put another picture where one stands already.
  @MainActor @Suite struct ChangedPictureTests {
    private struct Host: View {
      let blob: Sha256
      let pictures: KitPictures
      var body: some View {
        BlobPicture(blob: blob).frame(width: 100, height: 100)
          .environment(\.kitPictures, pictures)
      }
    }

    private func picture(_ red: CGFloat, _ blue: CGFloat) throws -> CGImage {
      let context = try #require(
        CGContext(
          data: nil, width: 10, height: 10, bitsPerComponent: 8, bytesPerRow: 0,
          space: CGColorSpace(name: CGColorSpace.sRGB)!,
          bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
      context.setFillColor(CGColor(srgbRed: red, green: 0, blue: blue, alpha: 1))
      context.fill(CGRect(x: 0, y: 0, width: 10, height: 10))
      return try #require(context.makeImage())
    }

    @Test func theOldPictureNeverStandsForTheNew() throws {
      let (red, blue) = (try picture(1, 0), try picture(0, 1))
      // The third is not to be had.
      let pictures = KitPictures { $0 == "a" ? red : $0 == "b" ? blue : nil }
      let host = NSHostingView(rootView: Host(blob: "a", pictures: pictures))
      let window = NSWindow(
        contentRect: NSRect(x: -9000, y: -9000, width: 100, height: 100),
        styleMask: [.borderless], backing: .buffered, defer: false)
      window.isReleasedWhenClosed = false
      window.contentView = host
      window.orderFrontRegardless()
      defer { window.close() }
      func middle(_ holds: (NSColor) -> Bool) throws -> Bool {
        for _ in 0..<300 {
          RunLoop.main.run(until: .now.addingTimeInterval(0.01))
          host.layoutSubtreeIfNeeded()
          let drawn = try #require(host.bitmapImageRepForCachingDisplay(in: host.bounds))
          host.cacheDisplay(in: host.bounds, to: drawn)
          let place = (drawn.pixelsWide / 2, drawn.pixelsHigh / 2)
          if let colour = drawn.colorAt(x: place.0, y: place.1)?.usingColorSpace(.sRGB),
            holds(colour)
          {
            return true
          }
        }
        return false
      }
      #expect(try middle { $0.redComponent > 0.8 && $0.blueComponent < 0.3 })
      host.rootView = Host(blob: "b", pictures: pictures)
      #expect(try middle { $0.blueComponent > 0.8 && $0.redComponent < 0.3 })
      host.rootView = Host(blob: "c", pictures: pictures)
      #expect(try middle { abs($0.blueComponent - $0.redComponent) < 0.1 })
    }
  }
#endif
