import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// What came in, one row for each thing with acts of its own (L20, rule 35). To answer one leaves the others.
///
/// An answer goes at once or not at all, and not through the outbox: there one answer that waits closes the whole card.
public enum DigestModule: CardModule {
  public static let kind = CardKind.digest
  public static let opensAsPage = true
  /// A row has some lines, so a talk shows fewer of them than of a table.
  static let itemsInTalk = 4

  public struct Model: Sendable {
    let body: DigestCard
    let card: CardId
    let thread: ThreadId

    /// Without a title of its own it says at least what it is.
    var title: String {
      body.title.allSatisfy(\.isWhitespace) ? Words.kind(DigestModule.kind.rawValue) : body.title
    }
    var asking: Int { body.items.count { $0.asks } }
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .digest(let body) = card.body else { throw WrongBody() }
    return Model(body: body, card: card.id, thread: card.threadId)
  }

  /// None of the card as a whole. They stand at the items.
  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] { [] }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    DigestView(model: model, limit: itemsInTalk, context: context)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    DigestView(model: model, limit: nil, context: context)
  }

  // MARK: What it says

  /// Those that a talk has room for: what asks comes first, then what is open. They stand in the order of the card.
  static func shown(_ items: [DigestItem], limit: Int?) -> [DigestItem] {
    guard let limit, items.count > limit else { return items }
    let places = items.indices.sorted {
      (items[$0].rank, $0) < (items[$1].rank, $1)
    }
    return places.prefix(limit).sorted().map { items[$0] }
  }

  /// "12 items · 2 ask you".
  static func facts(_ model: Model) -> String? {
    let count = model.body.items.count
    guard count > 0 else { return nil }
    let asks = model.asking
    return [
      count == 1 ? "1 item" : "\(count) items",
      asks == 0 ? nil : asks == 1 ? "1 asks you" : "\(asks) ask you",
    ].compactMap(\.self).joined(separator: " · ")
  }

  /// What is not on it, so that nobody takes it for everything (L07, rule 28).
  static func missing(_ body: DigestCard, limit: Int?, now: Date) -> [String] {
    let gaps = body.range.gaps
    var lines: [String] =
      if let limit, gaps.count > limit {
        ["Not everything was read: \(gaps.count) stretches of time are missing."]
      } else {
        gaps.map {
          "Not read from \(Words.moment(Date(millis: $0.from), now: now)) to \(Words.moment(Date(millis: $0.to), now: now))."
        }
      }
    if body.leftOut > 0 {
      lines.append(
        body.leftOut == 1
          ? "1 more is not on this card." : "\(body.leftOut) more are not on this card.")
    }
    return lines
  }

  // MARK: What it does

  enum Way: Equatable {
    /// The service itself shows it. The owner sees the whole address first.
    case page(URL)
    /// The card that it came on, in the talk of the bot that has gathered it.
    case card(CardId)
  }

  /// Where "Open" leads. Nil when nothing of it can be opened here: then there is no such act.
  static func way(to item: DigestItem, on card: CardId) -> Way? {
    guard item.actions.contains(.open) else { return nil }
    if let url = item.link.flatMap(URL.init(string:)), url.scheme == "https",
      WebLink.isAllowed(url)
    {
      return .page(url)
    }
    // An item of the morning card is named by the card that it came on.
    let named =
      item.source.kind == "card"
      ? item.source.ref : String(item.id.prefix { $0 != "/" })
    return named.hasPrefix("crd_") && named != card ? .card(named) : nil
  }

  @MainActor static func open(_ way: Way, on stage: Stage) {
    switch way {
    case .page(let url): stage.follow(url)
    case .card(let id): stage.open(id)
    }
  }

  /// One tap on one item. A reply is written in a talk of its own, and the owner is taken there.
  @MainActor static func answer(
    _ item: DigestItem, _ action: DigestAction, of model: Model, on stage: Stage
  ) async {
    let answer = CardAnswerBody(action: action.rawValue, ["item": .string(item.id)]).answer
    do {
      let got = try await stage.host.now(
        Mutation(
          kind: .answer, route: "POST /cards/\(model.card)/answer", body: ["answer": answer],
          threadId: model.thread, cardId: model.card))
      guard action == .draftReply, case .object(let said) = got,
        case .string(let talk)? = said["threadId"]
      else { return }
      stage.open(nil)
      stage.talk = talk
    } catch is CancellationError {} catch { stage.problem = Words.problem(error) }
  }
}

extension DigestItem {
  var isDone: Bool { done == true }
  /// It waits for the owner.
  var asks: Bool { asksOwner && !isDone }
  fileprivate var rank: Int { asks ? 0 : isDone ? 2 : 1 }
  /// Those that end it.
  var answers: [DigestAction] {
    isDone ? [] : [.draftReply, .dismiss].filter(actions.contains)
  }
}

private struct DigestView: View {
  let model: DigestModule.Model
  /// More than these are read on the page of the card, where all of them stand.
  let limit: Int?
  let context: CardContext
  /// The item whose answer is on its way.
  @State private var working: String?

  var body: some View {
    let items = DigestModule.shown(model.body.items, limit: limit)
    VStack(alignment: .leading, spacing: 0) {
      CardHead(
        Text(MarkedText.attributed(model.title)).exactly(),
        line: DigestModule.facts(model).map { Text(verbatim: $0) }
      )
      .accessibilityAddTraits(.isHeader)
      ForEach(Array(items.enumerated()), id: \.offset) { place, item in
        let isFirst = place == 0 || items[place - 1].section != item.section
        if isFirst, let section = item.section, !section.isEmpty {
          Text(MarkedText.attributed(section)).exactly().font(Letters.small.semibold)
            .foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Space.l)
            .accessibilityAddTraits(.isHeader)
        } else {
          Hairline().padding(.top, place == 0 ? Space.m : 0)
        }
        DigestRow(
          item: item, way: DigestModule.way(to: item, on: model.card), isWhole: limit == nil,
          answers: context.status.state == .open ? item.answers : [],
          canAnswer: context.isOpen && context.status.link.isLive && working == nil
        ) {
          DigestModule.open($0, on: context.stage)
        } answer: { action in
          answer(item, action)
        }
      }
      foot(items.count)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func foot(_ shown: Int) -> some View {
    let missing = DigestModule.missing(model.body, limit: limit, now: context.status.now)
    let isCut = shown < model.body.items.count
    let isAway =
      !context.status.link.isLive && context.isOpen
      && model.body.items.contains { !$0.answers.isEmpty }
    if isCut || isAway || !missing.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(missing.enumerated()), id: \.offset) { _, line in
          NoteLine(symbol: "exclamationmark.triangle", text: Text(verbatim: line))
        }
        if isAway {
          NoteLine(symbol: "wifi.slash", text: Text("Answers need a connection to your Mac."))
        }
        if isCut {
          QuietAction(
            to: Text("All \(model.body.items.count) items"), id: "digest.all", action: context.open)
        }
      }
      .padding(.top, Space.m)
    }
  }

  private func answer(_ item: DigestItem, _ action: DigestAction) {
    guard working == nil else { return }
    working = item.id
    let (model, stage) = (model, context.stage)
    Task {
      await DigestModule.answer(item, action, of: model, on: stage)
      working = nil
    }
  }
}

/// One thing that came in: who it is from, what it is, and what can be done with it.
private struct DigestRow: View {
  let item: DigestItem
  let way: DigestModule.Way?
  let isWhole: Bool
  let answers: [DigestAction]
  let canAnswer: Bool
  let open: (DigestModule.Way) -> Void
  let answer: (DigestAction) -> Void

  private static let linesInTalk = 3

  private var sender: String? { item.sender.flatMap { $0.isEmpty ? nil : $0 } }
  private var title: String { item.title.isEmpty ? "No title" : item.title }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      words
        .accessibilityElement(children: .combine)
        // Whoever listens hears what can be done with it before the next one is read.
        .accessibilityActions { acts }
      if way != nil || !answers.isEmpty {
        ActRow { acts }
      }
    }
    .padding(.vertical, Space.m)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("digest.item")
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      if let sender {
        // An address is never cut: a long name must not push it out of sight.
        Text(MarkedText.attributed(sender)).exactly().font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      Text(MarkedText.attributed(title)).exactly().font(Letters.message.medium)
        .foregroundStyle(item.isDone ? Tint.text2 : Tint.ink)
      if !item.summary.isEmpty, isWhole || !item.isDone {
        Text(MarkedText.attributed(item.summary)).exactly().font(Letters.second)
          .foregroundStyle(Tint.text2).lineLimit(isWhole ? nil : Self.linesInTalk)
      }
      if item.isDone {
        NoteLine(symbol: "checkmark", text: Text("Done"))
      } else if item.asks {
        Tag("Asks you").padding(.top, Space.xs)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var about: Text { Text(MarkedText.attributed(title)) }
  /// Each says of which item it is, for a card has as many of them as it has items.
  @ViewBuilder private var acts: some View {
    if answers.contains(.draftReply) {
      WordButton("Draft a reply", .ink, id: "digest.draft_reply") { answer(.draftReply) }
        .disabled(!canAnswer).accessibilityHint(about)
    }
    if let way {
      WordButton("Open", id: "digest.open") { open(way) }
        .accessibilityHint(about)
    }
    if answers.contains(.dismiss) {
      WordButton("Dismiss", id: "digest.dismiss") { answer(.dismiss) }
        .disabled(!canAnswer).accessibilityHint(about)
    }
  }
}

/// Words side by side from the left, and below each other where they do not fit.
private struct ActRow<Words: View>: View {
  @ViewBuilder let words: Words

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: Space.l) { words }.fixedSize()
      VStack(alignment: .leading, spacing: Space.l) { words }
    }
  }
}
