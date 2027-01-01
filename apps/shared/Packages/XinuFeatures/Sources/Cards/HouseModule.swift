import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuRooms
import XinuStore

/// What was done at home, or what is asked before it is done, with the tiles of the things it is about.
///
/// Its buttons move things that stand in a room, so they go at once or not at all: a lamp that switches minutes later
/// would be worse than one that does not switch.
public enum HouseModule: CardModule {
  public static let kind = CardKind.house

  public struct Model: Sendable {
    let card: CardRecord
    let body: HouseCard
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .house(let body) = card.body else { throw WrongBody() }
    return Model(card: card, body: body)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    func now(_ action: String, _ fields: JSONObject = [:]) -> ActionEffect {
      .atHome(
        Mutation(
          kind: .answer, route: "POST /cards/\(model.card.id)/answer",
          body: ["answer": CardAnswerBody(action: action, fields).answer],
          threadId: model.card.threadId, cardId: model.card.id))
    }
    if let ask = model.body.ask {
      switch ask.kind {
      case .which:
        return model.body.parts.filter { ask.parts.contains($0.id) }.map { part in
          let name = [part.name, part.room].compactMap(\.self).joined(separator: " · ")
          return CardAction(
            id: "pick.\(part.id)", title: "\(name)", style: .choice,
            effect: now("pick", ["part": .string(part.id)]))
        }
      case .house:
        return (ask.homes ?? []).map { home in
          CardAction(
            id: "house.\(home.home ?? "own")", title: "\(home.name)", style: .choice,
            effect: now("house", home.home.map { ["home": .string($0)] } ?? [:]))
        }
      case .do:
        return [
          CardAction(id: "no", title: "Not now", effect: now("no")),
          CardAction(
            id: "do", title: "\(ask.verb ?? "Do it")", style: .main, effect: now("do")),
        ]
      case .sign:
        guard let (stay, open) = sign(model.body, ask) else { return [] }
        return [
          CardAction(
            id: "no", title: "\(stay)", style: ask.ordered == true ? .plain : .main,
            effect: now("no")),
          CardAction(
            id: "open", title: "\(open.words)", style: ask.ordered == true ? .main : .plain,
            effect: .openAtHome(open.what)),
        ]
      default: return []
      }
    }
    guard undo(model.body, status) != nil else { return [] }
    return [
      CardAction(id: "undo", title: "Undo", symbol: "arrow.uturn.backward", effect: now("undo"))
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    HouseView(card: model.body, place: model.card.id, context: context)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    // The same card may stand in the talk behind this page.
    HouseView(card: model.body, place: "\(model.card.id) whole", context: context)
  }

  /// Only the owner’s own order makes the signed action primary. Older cards leave it quiet.
  static func sign(
    _ card: HouseCard, _ ask: HouseAsk
  ) -> (stay: String, open: (words: String, what: HouseOpening))? {
    guard ask.parts.count == 1, ask.set.count == 1, let setting = ask.set.first,
      let part = card.parts.first(where: { $0.id == ask.parts[0] })
    else { return nil }
    let (stay, does) = HouseSigned.words(part.kind, setting)
    return (
      ask.ordered == true ? "Not now" : stay,
      (
        ask.ordered == true ? does : "\(does) once",
        HouseOpening(
          part: part.id, name: part.name, setting: setting, reason: "\(does) \(part.name)")
      )
    )
  }

  /// What can be taken back now.
  fileprivate static func undo(_ card: HouseCard, _ status: CardStatus) -> HouseUndo? {
    card.ask == nil ? card.undo.flatMap { Date(millis: $0.until) > status.now ? $0 : nil } : nil
  }

  /// The first sentence says what was done, and the others what was left out and why. Without any it says at least what
  /// it is, for a page with nothing on it looks broken.
  static func split(_ line: String) -> (lead: String, rest: String?) {
    if line.allSatisfy(\.isWhitespace) { return (Words.kind(kind.rawValue), nil) }
    guard let end = line.range(of: #"[.?!] (?=\S)"#, options: .regularExpression) else {
      return (line, nil)
    }
    return (
      String(line[..<line.index(after: end.lowerBound)]), String(line[end.upperBound...])
    )
  }
}

private struct HouseView: View {
  let card: HouseCard
  /// Tells its tiles from those of the same things on other cards.
  let place: String
  let context: CardContext
  @Environment(RoomsModel.self) private var rooms: RoomsModel?

  var body: some View {
    let (lead, rest) = HouseModule.split(card.line)
    VStack(alignment: .leading, spacing: Space.m) {
      Text(verbatim: lead).font(Letters.message.semibold)
        .fixedSize(horizontal: false, vertical: true)
      // The things to choose from are the answers below, and no tiles as well.
      if card.ask?.kind != .which, !card.parts.isEmpty { tiles }
      if let rest {
        Text(verbatim: rest).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let old = HouseModule.undo(card, context.status)?.old(of: card.parts) {
        Text(verbatim: old).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
  }

  @ViewBuilder private var tiles: some View {
    if card.ask?.kind == .do, context.isOpen {
      Text("Last known status").font(Letters.second.medium).foregroundStyle(Tint.text2)
        .accessibilityAddTraits(.isHeader)
    }
    TileGrid(across: context.textSize.isAccessibilitySize ? 1 : 2, spacing: Space.tight) {
      ForEach(card.parts, id: \.id) { part in
        NamedTile(part, on: place, model: rooms)
      }
    }
    if let more = card.more, more > 0 {
      Text(more == 1 ? "And 1 more" : "And \(more) more").font(Letters.small)
        .foregroundStyle(Tint.text2)
    }
  }
}
