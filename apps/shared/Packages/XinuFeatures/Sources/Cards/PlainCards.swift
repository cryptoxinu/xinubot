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
          WordButton(.ink, id: "table.all", action: context.open) {
            Text("All \(model.rows.count) rows")
          }
        }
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
    let done = steps.count { $0.state == .done }
    // What runs now counts for a good half.
    let now = steps.contains { $0.state == .doing } ? 0.6 : 0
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
          StepRow(Text(verbatim: step.label), state(step), bot: context.bot)
        }
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }

  private static func state(_ step: ProgressStep) -> StepRow.State {
    switch step.state {
    case .done: .done
    case .doing: .now
    case .failed: .failed
    default: .toCome
    }
  }
}
