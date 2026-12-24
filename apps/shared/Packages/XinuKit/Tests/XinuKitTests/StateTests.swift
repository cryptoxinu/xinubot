import Foundation
import Look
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
    for words in [KitWords.needsNewerApp, KitWords.isChecking("Ledger"), KitWords.notChecked] {
      #expect(words.firstMatch(of: /[_\/\[\]{}]|[0-9]/) == nil)
    }
  }
}
