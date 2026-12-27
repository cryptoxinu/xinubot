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
  private let catalog = Catalog(registrations)

  private func progress(_ body: ProgressCard, _ catalog: Catalog? = nil) throws -> KitView {
    ProgressModule.view(
      try ProgressModule.model(samples.card(.progress(body))), catalog ?? self.catalog)
  }

  /// The screen for signing in comes with a later lane.
  private struct SignIn: Surface {
    static let id = "sign_in"
    static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
      EmptyView()
    }
  }

  @Test func aPieceOfWorkCountsItsOwnLines() throws {
    let states: [ProgressStep.State] = [.done, .done, .doing, .failed, .todo]
    let view = try progress(
      ProgressCard(title: "Fares", steps: states.map { ProgressStep(label: "x", state: $0) }))
    guard case .list(let list)? = view.blocks.last else { return #expect(Bool(false)) }
    #expect(list.rows.map(\.state) == [.done, .done, .now, .problem, .next])
    // What went wrong is never left out of a card.
    #expect(list.rows.map(\.keep) == [nil, nil, nil, true, nil])
  }

  private static let sources = ProgressCard(
    title: "Fares",
    steps: [
      ProgressStep(label: "Airline", state: .done, note: "14 fares"),
      ProgressStep(label: "Portal", state: .doing),
      ProgressStep(
        label: "Points", state: .waiting, note: "sign in", action: StepAction(kind: .signIn)),
      ProgressStep(label: "Rail", state: .waiting),
      ProgressStep(label: "Coach", state: .skipped, note: "terms not read"),
      ProgressStep(
        label: "Ferry", state: .failed,
        action: StepAction(kind: .openLink, url: "https://ferry.example/fares")),
      ProgressStep(
        label: "Car", state: .waiting, action: StepAction(kind: .openLink, url: "file:///etc")),
    ])

  @Test func aLineSaysWhereItStandsAndWhatItNeeds() throws {
    let view = try progress(Self.sources)
    guard case .list(let list)? = view.blocks.last else { return #expect(Bool(false)) }
    #expect(
      list.rows.map(\.detail) == [
        "Done · 14 fares", "Looking", "Needs you: sign in", "Waiting",
        "Not checked: terms not read", "Failed", "Needs you",
      ])
    #expect(
      list.rows.map(\.state) == [.done, .now, .need, .next, .notChecked, .problem, .need])
    // Neither has what this version cannot show, nor an address that it would not open, a button.
    #expect(list.rows.map(\.action) == [nil, nil, nil, nil, nil, "step5", nil])
    #expect(view.actions?.map(\.label) == ["Open the page"])
    let later = try progress(Self.sources, Catalog(registrations + [.surface(SignIn.self)]))
    #expect(later.actions?.map(\.label) == ["Sign in", "Open the page"])
  }

  @Test func theRoomSearchOffersHelpOnTheStepThatNeedsIt() throws {
    guard case .progress(let search) = Samples.waitingProgress else { throw WrongBody() }
    let view = try progress(search)
    guard case .list(let list)? = view.blocks.last else { throw WrongBody() }
    #expect(list.rows.map(\.state) == [.need, .problem, .notChecked, .now])
    #expect(list.rows.map(\.action) == ["step0", nil, nil, nil])
    #expect(view.actions?.map(\.label) == ["Open the page"])
    let skipped = try #require(list.rows.first { $0.state == .notChecked })
    #expect(skipped.detail == "Not checked: The hotel is closed for the season.")
  }

  @Test func aButtonOfALineShowsTheAddressFirst() throws {
    let stage = Stage(host: HarnessHost(), catalog: catalog)
    let model = try ProgressModule.model(samples.card(.progress(Self.sources)))
    func tap(_ id: ViewActionId) {
      ProgressModule.tap(
        KitAct(view: "vw_01JZ0000000000000000000001", rev: 1, action: id, values: [:]), model,
        stage)
    }
    tap("step2")
    #expect(stage.link == nil && stage.opened == nil && stage.problem == nil)
    tap("step5")
    #expect(stage.link?.url.absoluteString == "https://ferry.example/fares")
    #expect(stage.problem == nil)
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
    let view = try progress(
      ProgressCard(
        title: Samples.trickText,
        steps: [ProgressStep(label: Samples.trickText, state: .doing)]))
    guard case .list(let list)? = view.blocks.last else { return #expect(Bool(false)) }
    for text in [view.title, list.rows[0].title] {
      #expect(!MarkedText.hasMarks(text) && text.contains("["), "\(text)")
    }
  }

  @Test func theThreeLookAsTheKitDrawsThem() {
    look([Samples.table, Samples.progress, Samples.trip], "plain")
  }

  @Test func aLineForEachSourceLooksAsDrawn() {
    look([.progress(Self.sources)], "sources")
  }

  private func look(_ bodies: [CardRecord.Body], _ name: String) {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let cards = VStack(spacing: Space.page) {
      ForEach(bodies.indices, id: \.self) { index in
        CardFrame(
          card: samples.card(bodies[index]), status: CardStatus(state: .open),
          bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage,
          fullScreen: false)
      }
    }
    for problem in LookPicture.check(cards.padding(Space.page), name, width: 374) {
      Issue.record("\(problem)")
    }
  }
}
