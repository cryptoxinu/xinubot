import Foundation
import Look
import SwiftUI
import Testing
import XinuCards
import XinuCardsTesting
import XinuKit
import XinuProtocol

@testable import XinuFeatures

/// `table`, `progress` and `trip` stand on the screen as the kit draws them (`cards.l07_by_kit`).
@MainActor @Suite struct PlainViewTests {
  private let samples = Samples()
  private let card: CardId = "crd_01JZ0000000000000000000001"

  @Test func aPieceOfWorkCountsItsOwnLines() throws {
    let states: [ProgressStep.State] = [.done, .done, .doing, .failed, .todo]
    let view = PlainViews.progress(
      ProgressCard(title: "Fares", steps: states.map { ProgressStep(label: "x", state: $0) }),
      of: card)
    guard case .list(let list)? = view.blocks.last else { return #expect(Bool(false)) }
    #expect(list.rows.map(\.state) == [.done, .done, .now, .problem, .next])
    // What went wrong is never left out of a card.
    #expect(list.rows.map(\.keep) == [nil, nil, nil, true, nil])
  }

  @Test func aColumnOfNumbersIsReadDownAndTheFirstDecides() throws {
    guard case .table(let body) = Samples.table,
      case .table(let table)? = PlainViews.table(body, of: card).blocks.first
    else { return #expect(Bool(false)) }
    #expect(table.columns.map(\.kind) == [.text, .number, .number, .text])
    #expect(table.columns.map(\.decides) == [nil, true, nil, nil])
  }

  @Test func moreRowsThanACardHoldsLeadToAll() {
    let rows = (0..<12).map { ["\($0)"] }
    let long = PlainViews.table(TableCard(title: "T", columns: ["A"], rows: rows), of: card)
    #expect(long.actions?.map(\.label) == ["All 12 rows"])
    let short = PlainViews.table(
      TableCard(title: "T", columns: ["A"], rows: Array(rows.prefix(3))), of: card)
    #expect(short.actions?.isEmpty == true)
  }

  @Test func nothingHidesInTheWordsOfAPlainCard() throws {
    let view = PlainViews.progress(
      ProgressCard(
        title: Samples.trickText,
        steps: [ProgressStep(label: Samples.trickText, state: .doing)]), of: card)
    guard case .list(let list)? = view.blocks.last else { return #expect(Bool(false)) }
    for text in [view.title, list.rows[0].title] {
      #expect(!MarkedText.hasMarks(text) && text.contains("["), "\(text)")
    }
  }

  @Test func theThreeLookAsTheKitDrawsThem() {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let bodies = [Samples.table, Samples.progress, Samples.trip]
    let cards = VStack(spacing: Space.page) {
      ForEach(bodies.indices, id: \.self) { index in
        CardFrame(
          card: samples.card(bodies[index]), status: CardStatus(state: .open),
          bot: BotLook(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage,
          fullScreen: false)
      }
    }
    for problem in LookPicture.check(cards.padding(Space.page), "plain", width: 374) {
      Issue.record("\(problem)")
    }
  }
}
