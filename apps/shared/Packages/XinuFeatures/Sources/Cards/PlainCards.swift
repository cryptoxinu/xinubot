import Look
import SwiftUI
import XinuCards
import XinuKit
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
  public static let opensAsPage = true

  public static func model(_ card: CardRecord) throws -> KitView {
    guard case .table(let body) = card.body else { throw WrongBody() }
    return PlainViews.table(body, of: card.id)
  }

  public static func actions(_ model: KitView, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: KitView, _ context: CardContext) -> some View {
    PlainView(model, context)
  }

  public static func detail(_ model: KitView, _ context: CardContext) -> some View {
    PlainView(model, context)
  }
}

public enum ProgressModule: CardModule {
  public static let kind = CardKind.progress
  public static let opensAsPage = true

  public struct Model: Sendable {
    let view: KitView
    let body: ProgressCard
    let run: RunId?
    let thread: ThreadId
    let card: CardId
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .progress(let body) = card.body else { throw WrongBody() }
    return Model(
      view: PlainViews.progress(body, of: card.id), body: body, run: card.runId,
      thread: card.threadId, card: card.id)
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
    PlainView(model.view, context) { tap($0, model, context.stage) }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    PlainView(model.view, context) { tap($0, model, context.stage) }
  }

  /// A link opens after its address was shown. Nothing in the app signs in to a site or shows the bot's
  /// computer yet, and the button says so.
  @MainActor static func tap(_ act: KitAct, _ model: Model, _ stage: Stage) {
    guard let action = PlainViews.step(act, of: model.body) else { return }
    if let link = action.link {
      stage.follow(link)
    } else {
      stage.problem = Words.refusal(.unsupported)
    }
  }
}
