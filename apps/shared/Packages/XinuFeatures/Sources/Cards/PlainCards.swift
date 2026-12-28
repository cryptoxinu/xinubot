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

  public static func model(_ card: CardRecord) throws -> TextCard {
    guard case .text(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: TextCard, _ status: CardStatus) -> [CardAction] { [] }

  @ViewBuilder
  public static func row(_ model: TextCard, _ context: CardContext) -> some View {
    if model.isBlank {
      nothing
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        MarkdownView(model.markdown, limit: blocksInThread, more: context.open)
          .contextMenu { menu(model) }
        if let words = model.wordsForNotes { NotesPill(words: words) }
      }
    }
  }

  @ViewBuilder
  public static func detail(_ model: TextCard, _ context: CardContext) -> some View {
    if model.isBlank {
      nothing
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        MarkdownView(model.markdown)
        if let words = model.wordsForNotes {
          NotesPill(words: words)
        } else {
          SaveInNotes(words: model.markdown, isInMenu: false)
            .buttonStyle(RowStyle()).font(Letters.small.medium).foregroundStyle(Tint.ink)
        }
      }
    }
  }

  /// The words are the bot's, as in a message, so the same way out is there.
  @MainActor static func menu(_ model: TextCard) -> some View { SaveInNotes(words: model.markdown) }

  private static var nothing: some View { Text("Nothing in it").foregroundStyle(Tint.text2) }
}

extension TextCard {
  /// Share the original text, including anything beyond the thread's preview.
  var wordsForNotes: String? { saveIn == .notes ? markdown : nil }
  fileprivate var isBlank: Bool { markdown.allSatisfy(\.isWhitespace) }
}

/// On a card that a bot made for Notes. Bots write nothing there (R-640). The owner saves it with the share sheet, and nobody tells the app whether they did,
/// so nothing here says that it was saved.
private struct NotesPill: View {
  let words: String

  var body: some View {
    VStack(alignment: .trailing, spacing: Space.xs) {
      SharePill("Save in Notes", symbol: "note.text", id: "text.notes", words: words)
      Text("Pick Notes in the list that opens.").font(Letters.small).foregroundStyle(Tint.text2)
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

public enum TableModule: CardModule {
  public static let kind = CardKind.table
  public static let opensAsPage = true

  public struct Model: Sendable {
    let body: TableCard
    let card: CardId
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .table(let body) = card.body else { throw WrongBody() }
    return Model(body: body, card: card.id)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    drawn(model, context)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    drawn(model, context)
  }

  /// The one step is the way to what was changed in its rows, where this version of the app can show it.
  @MainActor
  private static func drawn(_ model: Model, _ context: CardContext) -> some View {
    let rows = records(model.body)
    let leads = !rows.isEmpty && context.stage.catalog.hasSurface(RecordChangesSurface.id)
    return PlainView(
      PlainViews.table(model.body, of: model.card, changes: leads ? RecordWords.title : nil),
      context
    ) { _ in
      context.perform(RecordChangesSurface.open(rows))
    }
  }

  /// The rows behind it, each by its first cell. A list that does not fit the rows leads nowhere.
  static func records(_ model: TableCard) -> [(id: RecordId, name: String)] {
    guard let records = model.records, records.count == model.rows.count else { return [] }
    return zip(records, model.rows).map { ($0, $1.first ?? "") }
  }
}

public enum ProgressModule: CardModule {
  public static let kind = CardKind.progress
  public static let opensAsPage = true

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
    drawn(model, context)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    drawn(model, context)
  }

  @MainActor
  private static func drawn(_ model: Model, _ context: CardContext) -> some View {
    PlainView(view(model, context.stage.catalog), context) { tap($0, model, context.stage) }
  }

  @MainActor static func view(_ model: Model, _ catalog: Catalog) -> KitView {
    PlainViews.progress(model.body, of: model.card) { $0.button(in: catalog)?.title }
  }

  /// What a button of a step does is said by the app, and only for what this version can open.
  @MainActor static func tap(_ act: KitAct, _ model: Model, _ stage: Stage) {
    let steps = model.body.steps
    guard let place = PlainViews.step(act), steps.indices.contains(place) else { return }
    switch steps[place].button(in: stage.catalog)?.effect {
    case .follow(let url): stage.follow(url)
    case .perform(let effect): Task { await stage.perform(effect, card: nil) }
    case nil: break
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
  let title: LocalizedStringResource
  let effect: Effect
}

extension ProgressStep {
  private static let longestNote = 80

  /// The daemon sends no longer one. A longer one is cut and not trusted.
  var shownNote: String? {
    guard let note, !note.isEmpty else { return nil }
    let visible = note.prefix(Self.longestNote)
    guard visible.endIndex != note.endIndex else { return note }
    return String(visible.dropLast()) + "…"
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
    _ surface: String, _ title: LocalizedStringResource, _ catalog: Catalog
  ) -> StepButton? {
    guard catalog.hasSurface(surface) else { return nil }
    return StepButton(
      id: surface, title: title, effect: .perform(.open(surface: surface, [:])))
  }
}
