import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuRooms
import XinuStore
import XinuSync

/// A rule for the house in one plain sentence. What can be chosen in it is a pill, and what the rule would have done and
/// what it runs into stands below. The words are those of code, and only the names in them
/// come from elsewhere.
struct RuleCard: View {
  let rule: ProposedRule
  let context: CardContext
  @Environment(RoomsModel.self) private var rooms: RoomsModel?
  @Environment(Client.self) private var client: Client?
  @Environment(\.isTryOut) private var isTryOut

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let offer = rule.offer {
        Text(MarkedText.attributed(offer)).exactly().font(Letters.message.semibold)
          .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("rule.offer")
      }
      if RuleText.canChange(rule), context.isOpen {
        Sentence {
          ForEach(Array(RuleText.pieces(rule).enumerated()), id: \.offset) { _, piece in
            switch piece {
            case .words(let words):
              Text(verbatim: MarkedText.legible(words)).font(Letters.lead).frame(
                minHeight: Size.touch)
            case .pill(let span, let number):
              InlinePill(MarkedText.legible(span.text), id: "rule.\(number)") { choices(of: span) }
            }
          }
        }
      } else {
        Text(MarkedText.attributed(RuleText.whole(rule))).exactly().font(Letters.lead)
          .fixedSize(horizontal: false, vertical: true)
      }
      ForEach([rule.tested, rule.changes].filter { !$0.isEmpty }, id: \.self) { line in
        Text(MarkedText.attributed(line)).exactly().font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      ForEach(rule.overlaps, id: \.self) { line in
        NoteLine(
          symbol: "exclamationmark.triangle", text: Text(MarkedText.attributed(line)).exactly())
      }
      if isUntold { untold }
    }
  }

  /// The card says how it was when it was made. This phone knows how it is now.
  private var isUntold: Bool {
    rule.presence == .untold && context.isOpen && client?.home?.works != true
  }

  @ViewBuilder private var untold: some View {
    NoteLine(
      symbol: "location.slash",
      text: client?.home == nil
        ? Text(
          "No phone says when you are home, so this would never start. Turn that on in Xinu Bot on your iPhone, in Rooms."
        )
        : Text("This iPhone does not say yet when you are home, so this would never start."))
    if client?.home != nil, let rooms, !isTryOut {
      Pill("Say when I am home", .pale, id: "rule.home") { rooms.showsHome = true }
    }
  }

  private func choices(of span: RuleSpan) -> some View {
    ForEach(Array((span.choices ?? []).enumerated()), id: \.offset) { _, choice in
      Button(MarkedText.legible(choice.text)) {
        guard let change = RuleText.change(rule, span, to: choice) else { return }
        context.perform(.now(change))
      }
    }
  }
}

enum RuleText {
  enum Piece: Equatable {
    case words(String)
    /// `number`: which of the spans it is.
    case pill(RuleSpan, Int)
  }

  static func whole(_ rule: ProposedRule) -> String { rule.spans.map(\.text).joined() }

  /// A server from before this sends no version, and takes neither a pill nor a try.
  static func canChange(_ rule: ProposedRule) -> Bool {
    rule.version != nil && rule.spans.contains(where: isPill)
  }
  private static func isPill(_ span: RuleSpan) -> Bool {
    span.field != nil && (span.choices ?? []).count > 1
  }

  /// All that stands between two pills is one run of words.
  static func pieces(_ rule: ProposedRule) -> [Piece] {
    var all: [Piece] = []
    var words = ""
    func flush() {
      let run = words.trimmingCharacters(in: .whitespaces)
      if !run.isEmpty { all.append(.words(run)) }
      words = ""
    }
    for (number, span) in rule.spans.enumerated() {
      if isPill(span) {
        flush()
        all.append(.pill(span, number))
      } else {
        words += span.text
      }
    }
    flush()
    return all
  }

  private static func path(_ rule: ProposedRule) -> String {
    "/house/rules/\(rule.bot)/\(rule.slug)"
  }

  static func change(_ rule: ProposedRule, _ span: RuleSpan, to choice: RuleChoice) -> Mutation? {
    guard let version = rule.version, let field = span.field, choice.value != span.value else {
      return nil
    }
    return Mutation(
      kind: .other, route: "PATCH \(path(rule))",
      body: [
        "version": .integer(Int64(version)), "field": .string(field), "value": choice.value,
      ])
  }

  /// It moves real things once, now or not at all.
  static func tries(_ rule: ProposedRule) -> Mutation? {
    guard let version = rule.version else { return nil }
    return Mutation(
      kind: .other, route: "POST \(path(rule))/try", body: ["version": .integer(Int64(version))])
  }
}
