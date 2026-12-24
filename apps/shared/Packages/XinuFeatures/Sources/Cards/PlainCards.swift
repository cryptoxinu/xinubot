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
      if let title = model.title, !title.isEmpty { Text(title).font(Letters.strong) }
      if model.rows.isEmpty {
        Text("No rows").font(Letters.text).foregroundStyle(Tint.quiet)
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
      if !model.body.title.isEmpty { Text(model.body.title).font(Letters.strong) }
      ForEach(Array(model.body.steps.enumerated()), id: \.offset) { _, step in
        StepLine(step: step, stage: context.stage)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }
}

private struct StepLine: View {
  let step: ProgressStep
  let stage: Stage

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      HStack(alignment: .firstTextBaseline, spacing: Space.s) {
        Image(systemName: look.symbol).foregroundStyle(look.tint)
          .contentTransition(.symbolEffect(.replace))
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(step.label).font(Letters.text)
            .foregroundStyle(step.isAhead ? Tint.quiet : Color.primary)
          if let note = step.shownNote {
            Text(MarkedText.attributed(note)).font(Letters.note).foregroundStyle(Tint.quiet)
          }
        }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        Text("\(step.label), \(Text(look.word))\(step.shownNote.map { ", \($0)" } ?? "")"))
      if let button = step.button(in: stage.catalog) {
        QuietButton(button.title, .line, id: "step.\(button.id)") {
          switch button.effect {
          case .follow(let url): stage.follow(url)
          case .perform(let effect): Task { await stage.perform(effect, card: nil) }
          }
        }
      }
    }
  }

  private var look: (symbol: String, tint: Color, word: LocalizedStringKey) {
    switch step.state {
    case .done: ("checkmark.circle.fill", Tint.good, "done")
    case .doing: ("circle.dotted.circle", Tint.accent, "in progress")
    case .failed: ("exclamationmark.circle.fill", Tint.bad, "failed")
    case .waiting: ("clock", .secondary, "waiting")
    case .skipped: ("minus.circle", .secondary, "left out")
    default: ("circle", .secondary, "not started")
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
  private static let longestNote = 80

  var isAhead: Bool { state == .todo || state == .skipped }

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
