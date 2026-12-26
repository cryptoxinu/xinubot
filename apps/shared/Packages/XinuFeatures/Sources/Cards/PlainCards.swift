import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// Words of a bot that belong on a card of their own.
public enum TextModule: CardModule {
  public static let kind = CardKind.text
  public static let look = CardLook.bubble
  private static let blocksInThread = 6

  public static func model(_ card: CardRecord) throws -> String {
    guard case .text(let body) = card.body else { throw WrongBody() }
    return body.markdown
  }

  public static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }

  @ViewBuilder
  public static func row(_ model: String, _ context: CardContext) -> some View {
    if model.allSatisfy(\.isWhitespace) {
      Text("Nothing in it").foregroundStyle(Tint.text2)
    } else {
      MarkdownView(model, limit: blocksInThread, more: context.open)
    }
  }

  public static func detail(_ model: String, _ context: CardContext) -> some View {
    MarkdownView(model)
  }
}

public enum TableModule: CardModule {
  public static let kind = CardKind.table

  public static func model(_ card: CardRecord) throws -> TableCard {
    guard case .table(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: TableCard, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: TableCard, _ context: CardContext) -> some View {
    table(model, limit: Size.tableRowsInThread, context)
  }

  public static func detail(_ model: TableCard, _ context: CardContext) -> some View {
    table(model, limit: nil, context)
  }

  @MainActor
  private static func table(_ model: TableCard, limit: Int?, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let title = model.title, !title.isEmpty { Text(title).font(Letters.message.semibold) }
      if model.rows.isEmpty {
        Text("No rows").font(Letters.second).foregroundStyle(Tint.text2)
      } else {
        TableGrid(rows: [model.columns] + model.rows, limit: limit)
        if let limit, model.rows.count > limit {
          QuietAction(
            to: Text("All \(model.rows.count) rows"), id: "table.all", action: context.open)
        }
      }
      changes(model, context)
    }
  }
}

extension TableModule {
  /// The rows behind it, each by its first cell. A list that does not fit the rows leads nowhere.
  static func records(_ model: TableCard) -> [(id: RecordId, name: String)] {
    guard let records = model.records, records.count == model.rows.count else { return [] }
    return zip(records, model.rows).map { ($0, $1.first ?? "") }
  }

  @MainActor @ViewBuilder
  fileprivate static func changes(_ model: TableCard, _ context: CardContext) -> some View {
    let rows = records(model)
    if !rows.isEmpty, context.stage.catalog.hasSurface(RecordChangesSurface.id) {
      QuietAction(to: Text(RecordWords.title), id: "table.changes") {
        context.perform(RecordChangesSurface.open(rows))
      }
    }
  }
}

public enum ProgressModule: CardModule {
  public static let kind = CardKind.progress
  public static let look = CardLook.headed

  public struct Model: Sendable {
    let body: ProgressCard
    let run: RunId?
    let thread: ThreadId
    let card: CardId
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .progress(let body) = card.body else { throw WrongBody() }
    return Model(body: body, run: card.runId, thread: card.threadId, card: card.id)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    guard let run = model.run else { return [] }
    let stop = Mutation(
      kind: .cancel, route: "POST /runs/\(run)/cancel", threadId: model.thread, cardId: model.card)
    return [
      CardAction(
        id: "stop", title: "Stop", style: .destructive, effect: .queue(stop),
        confirm: "Stop this work? What is done stays done.")
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    let steps = model.body.steps
    let done = steps.count(where: \.isOver)
    // What runs now counts for a good half.
    let now = steps.contains { $0.state == .doing || $0.state == .waiting } ? 0.6 : 0
    return VStack(alignment: .leading, spacing: Space.card) {
      CardHead(
        Text(model.body.title.isEmpty ? Words.kind("progress") : model.body.title),
        line: steps.isEmpty
          ? nil
          : done == steps.count
            ? Text("Done") : Text("Step \(min(done + 1, steps.count)) of \(steps.count)")
      )
      // "Stop" stands beside it.
      .padding(.trailing, Size.touch + Space.s)
      if !steps.isEmpty { ProgressBar((Double(done) + now) / Double(steps.count)) }
      VStack(alignment: .leading, spacing: Space.m) {
        ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
          StepLine(step: step, context: context)
        }
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }

}

private struct StepLine: View {
  let step: ProgressStep
  let context: CardContext

  var body: some View {
    StepRow(
      Text(verbatim: step.label), state,
      note: step.shownNote.map { Text(MarkedText.attributed($0)) }, bot: context.bot
    ) {
      if let button = step.button(in: context.stage.catalog) {
        WordButton(button.title, .ink, id: "step.\(button.id)") {
          switch button.effect {
          case .follow(let url): context.stage.follow(url)
          case .perform(let effect): Task { await context.stage.perform(effect, card: nil) }
          }
        }
      }
    }
  }

  private var state: StepState {
    switch step.state {
    case .done: .done
    case .doing: .now
    case .waiting: .waiting
    case .skipped: .leftOut
    case .failed: .failed
    default: .toCome
    }
  }
}

/// The one button of a step.
struct StepButton {
  enum Effect {
    /// An address, which the owner sees in full before it opens.
    case follow(URL)
    case perform(ActionEffect)
  }
  let id: String
  let title: LocalizedStringKey
  let effect: Effect
}

extension ProgressStep {
  /// Nothing is left to do for it.
  var isOver: Bool { state == .done || state == .skipped }

  private static let longestNote = 80

  /// The daemon sends no longer one. A longer one is cut and not trusted.
  var shownNote: String? {
    note.flatMap { $0.isEmpty ? nil : String($0.prefix(Self.longestNote)) }
  }

  /// Only while the step needs the owner, and only for what this version can open.
  @MainActor func button(in catalog: Catalog) -> StepButton? {
    guard let action, state == .waiting || state == .doing || state == .failed else { return nil }
    switch action.kind {
    case .openLink:
      guard let url = action.url.flatMap(URL.init(string:)), WebLink.isAllowed(url) else {
        return nil
      }
      return StepButton(id: "open_link", title: "Open the page", effect: .follow(url))
    case .signIn: return Self.screen("sign_in", "Sign in", catalog)
    case .openComputer: return Self.screen("computer", "Open the screen", catalog)
    case .unknown: return nil
    }
  }

  @MainActor private static func screen(
    _ surface: String, _ title: LocalizedStringKey, _ catalog: Catalog
  ) -> StepButton? {
    guard catalog.hasSurface(surface) else { return nil }
    return StepButton(
      id: surface, title: title, effect: .perform(.open(surface: surface, [:])))
  }
}
