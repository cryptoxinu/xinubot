import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// Words of a bot that belong on a card of their own.
public enum TextModule: CardModule {
  public static let kind = CardKind.text
  private static let blocksInThread = 6

  public static func model(_ card: CardRecord) throws -> String {
    guard case .text(let body) = card.body else { throw WrongBody() }
    return body.markdown
  }

  public static func actions(_ model: String, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: String, _ context: CardContext) -> some View {
    MarkdownView(model, limit: blocksInThread)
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
    table(model, limit: Size.tableRowsInThread)
  }

  public static func detail(_ model: TableCard, _ context: CardContext) -> some View {
    table(model, limit: nil)
  }

  @MainActor
  private static func table(_ model: TableCard, limit: Int?) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let title = model.title, !title.isEmpty { Text(title).font(Letters.message.semibold) }
      if model.rows.isEmpty {
        Text("No rows").font(Letters.second).foregroundStyle(Tint.text2)
      } else {
        TableGrid(rows: [model.columns] + model.rows, limit: limit)
      }
    }
  }
}

public enum ProgressModule: CardModule {
  public static let kind = CardKind.progress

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
    VStack(alignment: .leading, spacing: Space.m) {
      if !model.body.title.isEmpty { Text(model.body.title).font(Letters.message.semibold) }
      ForEach(Array(model.body.steps.enumerated()), id: \.offset) { _, step in StepLine(step: step)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}

private struct StepLine: View {
  let step: ProgressStep

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Image(systemName: look.symbol).foregroundStyle(look.tint)
        .contentTransition(.symbolEffect(.replace))
        .accessibilityHidden(true)
      Text(step.label).font(Letters.second)
        .foregroundStyle(step.state == .todo ? Tint.text2 : Color.primary)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text("\(step.label), \(Text(look.word))"))
  }

  private var look: (symbol: String, tint: Color, word: LocalizedStringKey) {
    switch step.state {
    case .done: ("checkmark.circle.fill", Tint.text2, "done")
    case .doing: ("circle.dotted.circle", Tint.ink, "in progress")
    case .failed: ("exclamationmark.circle.fill", Tint.danger, "failed")
    default: ("circle", .secondary, "not started")
    }
  }
}
