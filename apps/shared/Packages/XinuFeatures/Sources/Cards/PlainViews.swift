import Foundation
import Look
import SwiftUI
import XinuCards
import XinuKit
import XinuProtocol

/// The plain cards of a bot, a table, a piece of work and a trip, as views of the kit, so that they look like
/// everything else that a bot shows (R-411). Their payloads stay as they are.
enum PlainViews {
  static let all = "all"
  private static let first = "first"
  private static let second = "second"

  /// Text of a bot in which nothing hides. A view was cleaned by the daemon; a plain card was not.
  private static func seen(_ text: String) -> String {
    MarkedText.pieces(text).map { piece in
      switch piece {
      case .plain(let text): text
      case .mark(let name): "[\(name)]"
      }
    }.joined()
  }

  private static func view(
    _ card: CardId, _ title: String?, kind: String, aside: Value? = nil, _ blocks: [Block],
    _ actions: [Action] = []
  ) -> KitView {
    let title = seen(title ?? "")
    return KitView(
      id: "vw_" + card.drop { $0 != "_" }.dropFirst(), rev: 1,
      title: title.allSatisfy(\.isWhitespace) ? Words.kind(kind) : title, aside: aside,
      lead: first, blocks: blocks, actions: actions)
  }

  private static func open(_ words: LocalizedStringResource) -> Action {
    Action(
      id: all, label: String(localized: words), role: .quiet, does: Does(local: LocalOp(op: .open)))
  }

  // MARK: Table

  /// How many rows stand on a card. More of them are behind "All 12 rows".
  private static let rowsOnCard = 3

  static func table(_ body: TableCard, of card: CardId) -> KitView {
    let numbers = body.columns.indices.filter { column in
      let cells = body.rows.compactMap { $0.indices.contains(column) ? $0[column] : nil }
        .filter { !$0.isEmpty }
      return column > 0 && !cells.isEmpty && cells.allSatisfy(isNumber)
    }
    let columns = body.columns.enumerated().map { place, name in
      Column(
        key: "c\(place)", title: seen(name), kind: numbers.contains(place) ? .number : .text,
        decides: place == numbers.first ? true : nil)
    }
    let rows = body.rows.enumerated().map { place, cells in
      TableRow(
        id: "r\(place)",
        cells: Dictionary(
          uniqueKeysWithValues: zip(columns, cells).map { ($0.key, .string(seen($1))) }))
    }
    let table = Block.table(TableBlock(id: first, columns: columns, rows: rows))
    return view(
      card, body.title, kind: "table", columns.isEmpty ? [] : [table],
      rows.count > rowsOnCard ? [open("All \(rows.count) rows")] : [])
  }

  /// "€94", "6 min" or "12.5 %": what is read down a column.
  private static func isNumber(_ cell: String) -> Bool {
    guard cell.count <= 14, let digit = cell.firstIndex(where: \.isNumber) else { return false }
    return cell[..<digit].allSatisfy {
      $0.isCurrencySymbol || $0.isWhitespace || "+-\u{2212}".contains($0)
    }
  }

  // MARK: Progress

  static func progress(_ body: ProgressCard, of card: CardId) -> KitView {
    // Plain steps need no words beside their signs. Where one line says more, every line says where it stands.
    let speaks = body.steps.contains { step in
      step.note != nil || step.action != nil || [.waiting, .skipped].contains(step.state)
    }
    let rows = body.steps.enumerated().map { place, step in
      ListRow(
        id: "s\(place)", title: seen(step.label), detail: speaks ? standing(step) : nil,
        state: state(step),
        keep: [.problem, .need, .notChecked].contains(state(step)) ? true : nil,
        action: button(step) == nil ? nil : "\(stepButton)\(place)")
    }
    guard !rows.isEmpty else { return view(card, body.title, kind: "progress", []) }
    let done = Worked(rule: .progress, of: RowsRef(block: second), unit: words("done"))
    let bar = StatBlock(
      id: first, value: .worked(done),
      goal: .worked(Worked(rule: .count, of: RowsRef(block: second))))
    let buttons = body.steps.enumerated().compactMap { place, step in
      button(step).map {
        let id = "\(stepButton)\(place)"
        return Action(id: id, label: words($0), does: Does(step: id))
      }
    }
    return view(
      card, body.title, kind: "progress", aside: .worked(done),
      [.stat(bar), .list(ListBlock(id: second, lead: .state, rows: rows))], buttons)
  }

  private static let stepButton = "step"

  /// What the button of a step is for. The kit knows it by its id only.
  static func step(_ act: KitAct, of body: ProgressCard) -> StepAction? {
    guard act.action.hasPrefix(stepButton),
      let place = Int(act.action.dropFirst(stepButton.count)), body.steps.indices.contains(place)
    else { return nil }
    return body.steps[place].action
  }

  /// A button of a kind that this app does not know, or with an address it would not open, is not drawn.
  private static func button(_ step: ProgressStep) -> LocalizedStringResource? {
    switch step.action?.kind {
    case .signIn: "Sign in"
    case .openComputer: "Open the computer"
    case .openLink: step.action?.link == nil ? nil : "Open link"
    default: nil
    }
  }

  private static func state(_ step: ProgressStep) -> RowState {
    switch step.state {
    case .done: .done
    case .doing: .now
    case .failed: .problem
    case .skipped: .notChecked
    // Work waits for the owner where a button stands, and for its turn where none does.
    case .waiting where step.action != nil: .need
    default: .next
    }
  }

  private static func standing(_ step: ProgressStep) -> String {
    let state =
      switch state(step) {
      case .done: words("Done")
      case .now: words("Looking")
      case .problem: words("Failed")
      case .notChecked: words("Not checked")
      case .need: words("Needs you")
      default: step.state == .waiting ? words("Waiting") : words("Next")
      }
    let note = seen(step.note ?? "")
    return note.allSatisfy(\.isWhitespace)
      ? state
      : [.need, .notChecked].contains(self.state(step)) ? "\(state): \(note)" : "\(state) · \(note)"
  }

  // MARK: Trip

  static func trip(_ body: TripCard, of card: CardId) -> KitView {
    let events = body.segments.map { segment in
      let times = LocalTime.both(segment.start, segment.end)
      let facts = facts(segment)
      return TimelineEvent(
        id: segment.recordId, at: times.start, until: times.until,
        day: times.start.map { String($0.prefix(10)) }, title: seen(places(segment)),
        detail: facts.isEmpty ? nil : facts.joined(separator: " · "), tag: tag(segment))
    }
    let gaps = body.gaps.enumerated().map { place, gap in
      ListRow(id: "g\(place)", title: seen("\(gap.date): \(gap.problem)"), keep: true)
    }
    var blocks: [Block] = []
    if !events.isEmpty { blocks.append(.timeline(TimelineBlock(id: first, events: events))) }
    if !gaps.isEmpty { blocks.append(.list(ListBlock(id: second, rows: gaps))) }
    return view(
      card, body.trip, kind: "trip", blocks,
      events.count > rowsOnCard ? [open("The whole trip")] : [])
  }

  private static func places(_ segment: TripSegment) -> String {
    let names = [segment.startPlace, segment.endPlace].filter { !$0.isEmpty }
      .reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
    // A room is where it is; only a way has two ends.
    return names.count == 1 && !segment.provider.isEmpty
      ? segment.provider : names.isEmpty ? segment.service : names.joined(separator: " → ")
  }

  private static func facts(_ segment: TripSegment) -> [String] {
    let title = places(segment)
    let place = segment.startPlace == segment.endPlace ? segment.startPlace : ""
    return [segment.provider, segment.service, segment.reference, place, segment.hours ?? ""]
      .filter { !$0.isEmpty && $0 != title }.map(seen)
  }

  private static func tag(_ segment: TripSegment) -> String? {
    switch segment.status {
    case .changed: words("Changed")
    case .cancelled: words("Cancelled")
    default: nil
    }
  }

  private static func words(_ words: LocalizedStringResource) -> String {
    String(localized: words)
  }
}

extension StepAction {
  /// Where the button leads. The owner sees the whole address before it opens.
  var link: URL? {
    guard kind == .openLink, let url = url.flatMap({ URL(string: $0) }), WebLink.isAllowed(url)
    else { return nil }
    return url
  }
}

/// A plain card, drawn by the kit inside the frame of the cards, or whole on a screen of its own.
struct PlainView: View {
  let context: CardContext
  @State private var model: KitModel
  private let step: @MainActor (KitAct) -> Void

  init(
    _ view: KitView, _ context: CardContext, step: @escaping @MainActor (KitAct) -> Void = { _ in }
  ) {
    self.context = context
    self.step = step
    _model = State(initialValue: KitModel(view, ofEngine: true))
    sent = view
  }

  private let sent: KitView

  var body: some View {
    Group {
      if context.isInTalk {
        KitCard(model, bot: context.bot, isFramed: true, act: act)
      } else {
        KitPage(model, bot: context.bot, act: act).pageTitle(model.view.title)
      }
    }
    .onChange(of: sent) { model.take($1) }
  }

  private func act(_ outgoing: KitOutgoing) {
    switch outgoing {
    case .open: context.open()
    case .step(let act): step(act)
    default: break
    }
  }
}
