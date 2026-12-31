import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// Something that the bot noticed by itself: what, why the owner sees it, and the words it came from. No answer sends, pays
/// or deletes anything, so none needs a signature. What a yes has made stands on the card, and can be taken back.
public enum FindModule: CardModule {
  public static let kind = CardKind.find

  public struct Model: Sendable {
    let body: FindCard
    let thread: ThreadId
    let card: CardId

    /// Without a title it says at least what it is.
    var title: String {
      body.title.allSatisfy(\.isWhitespace) ? Words.kind(FindModule.kind.rawValue) : body.title
    }

    func answer(_ state: FindStateRequest.State, _ act: NoticedAct? = nil, line: Int? = nil)
      -> ActionEffect
    {
      .queue(FindModule.said(state, act, line: line, of: body.findId, thread: thread, card: card))
    }
  }

  /// The same from a card and from a row of the day.
  static func said(
    _ state: FindStateRequest.State, _ act: NoticedAct? = nil, line: Int? = nil, of find: NoticedId,
    thread: ThreadId?, card: CardId?
  ) -> Mutation {
    var fields: JSONObject = ["state": .string(state.rawValue)]
    fields["line"] = line.map { .integer(Int64($0)) }
    fields["act"] = act.map { .string($0.rawValue) }
    return Mutation(
      kind: .answer, route: "POST /finds/\(find)/state", body: fields, threadId: thread,
      cardId: card)
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .find(let body) = card.body else { throw WrongBody() }
    return Model(body: body, thread: card.threadId, card: card.id)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let more = model.body.more
    if status.state == .resolved {
      guard more.contains(.undo) else { return [] }
      return [CardAction(id: "undo", title: "Undo", effect: model.answer(.undo), afterAnswer: true)]
    }
    var seen: Set<String> = []
    // An act that this version does not know has no button: nobody could say what it does.
    func key(_ choice: NoticedChoice) -> String {
      choice.act.rawValue + (choice.line.map { ".\($0)" } ?? "")
    }
    let choices = (model.body.choices + (model.body.extra ?? [])).filter {
      NoticedAct.known.contains($0.act) && !$0.label.isEmpty
        && seen.insert(key($0)).inserted
    }
    return choices.enumerated().map { place, choice in
      CardAction(
        id: key(choice), title: "\(choice.label)", style: place == 0 ? .main : .plain,
        effect: model.answer(.yes, choice.act, line: choice.line), ends: choice.act == .done)
    }
      + (more.contains(.later)
        ? [CardAction(id: "later", title: "Later", effect: model.answer(.later))] : [])
      + (more.contains(.notRight)
        ? [
          CardAction(
            id: "not_right", title: "Not right", effect: model.answer(.notRight), ends: true)
        ] : [])
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    FindView(model: model, isWhole: false, stage: context.stage)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    FindView(model: model, isWhole: true, stage: context.stage)
  }

  static func symbol(_ kind: NoticedKind) -> String {
    switch kind {
    case .promise: "hand.raised"
    case .waitsForYou: "arrowshape.turn.up.left"
    case .noAnswer: "hourglass"
    case .bill: "creditcard"
    case .renewal: "arrow.triangle.2.circlepath"
    case .delivery: "shippingbox"
    case .birthday: "gift"
    case .expiry: "calendar.badge.exclamationmark"
    case .conflict: "calendar"
    case .meeting: "person.2"
    case .change: "calendar.badge.clock"
    case .repeat: "repeat"
    case .prepare: "list.clipboard"
    case .travel: "car"
    case .unknown: "eye"
    }
  }

  /// Where the mail stands with its service. Nothing but a page of the web is opened from here.
  static func link(_ url: String?) -> URL? {
    url.flatMap(URL.init(string:)).flatMap {
      $0.scheme?.lowercased() == "https" && $0.host() != nil ? $0 : nil
    }
  }

  /// "Mail: Dana, 4 January". The label is whatever stands in the mail or the calendar.
  static func source(_ from: NoticedSource) -> String {
    switch from.kind {
    case .mail: "Mail: \(from.label)"
    case .event: "Calendar: \(from.label)"
    case .reminder: "Reminder: \(from.label)"
    case .unknown: from.label
    }
  }

  static func symbol(_ prepared: NoticedPrepared) -> String {
    switch prepared.kind {
    case .reminder: "bell"
    case .draft: "square.and.pencil"
    case .hold: "calendar"
    case .unknown: "checkmark"
    }
  }
}

private struct FindView: View {
  let model: FindModule.Model
  /// In a talk the first lines are enough, and where it comes from is read on the page of the card.
  let isWhole: Bool
  let stage: Stage

  private static let linesInTalk = 3
  @Environment(\.openURL) private var openURL

  private var card: FindCard { model.body }
  private var link: URL? { card.from.lazy.compactMap { FindModule.link($0.url) }.first }
  private var lines: [String] {
    let all = (card.lines ?? []).filter { !$0.isEmpty }
    return isWhole ? all : Array(all.prefix(Self.linesInTalk))
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TileRow(
        FindModule.symbol(card.kind), title: Text(MarkedText.attributed(model.title)).exactly(),
        line: card.why.isEmpty ? nil : Text(MarkedText.attributed(card.why)).exactly())
      if let quote = card.quote, !quote.isEmpty {
        NoteLine(
          symbol: "text.quote", text: Text("“\(Text(MarkedText.attributed(quote)).exactly())”"))
      }
      ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
        Text(MarkedText.attributed(line)).exactly().font(Letters.second)
          .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
      }
      ForEach(Array(card.prepared.enumerated()), id: \.offset) { _, made in prepared(made) }
      if let link, card.more.contains(.openSource) {
        WordButton("Open the mail", .ink, id: "find.source") { openURL(link) }
      }
      if isWhole {
        ForEach(Array(card.from.enumerated()), id: \.offset) { _, from in
          NoteLine(
            symbol: "doc.text.magnifyingglass",
            text: Text(MarkedText.attributed(FindModule.source(from))).exactly())
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// A draft has a talk of its own, and the way there. Nothing of it is sent before the owner sends it.
  @ViewBuilder private func prepared(_ made: NoticedPrepared) -> some View {
    if made.kind == .draft, let thread = made.threadId {
      WordButton(
        card.kind == .change ? "\(made.text)" : "Open the draft", .ink, id: "find.draft.\(thread)"
      ) {
        stage.open(nil)
        stage.talk = thread
      }
    } else {
      NoteLine(symbol: FindModule.symbol(made), text: Text(MarkedText.attributed(made.text)))
    }
  }
}
