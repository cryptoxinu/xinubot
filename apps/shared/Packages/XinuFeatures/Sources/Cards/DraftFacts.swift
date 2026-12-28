import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// What code on the Mac states of where a draft goes and of what it does there, one line each. No bot has a word in it.
/// The card and the signing sheet say the same.
struct DraftFacts: View {
  let facts: [DraftFact]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(facts.enumerated()), id: \.offset) { _, fact in
        NoteLine(
          symbol: Self.symbol(fact.kind), text: Text(MarkedText.attributed(Self.words(fact))),
          tint: Self.isWarning(fact.kind) ? Tint.danger : Tint.ink)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("draft.facts")
  }

  /// A kind that this app does not know yet is one, as nobody can say here how grave it is.
  static func isWarning(_ kind: DraftFactKind) -> Bool {
    switch kind {
    case .callsEveryone, .otherCompany, .unknown: true
    case .firstPost, .readers: false
    }
  }

  static func symbol(_ kind: DraftFactKind) -> String {
    switch kind {
    case .callsEveryone, .unknown: "exclamationmark.triangle.fill"
    case .otherCompany: "building.2"
    case .firstPost: "lock.open"
    case .readers: "person.2"
    }
  }

  /// In the words of the app. Where it lacks a part of it, in those of the Mac.
  static func words(_ fact: DraftFact) -> String {
    guard let place = fact.place else { return fact.text }
    switch fact.kind {
    case .callsEveryone:
      guard let words = fact.words, !words.isEmpty else { return fact.text }
      return String(
        localized: "Calls everyone in \(place) with \(words.formatted(.list(type: .and)))")
    case .otherCompany:
      return switch fact.count {
      case nil: String(localized: "Another company shares \(place)")
      case 1: String(localized: "1 person from another company reads \(place)")
      case let count?: String(localized: "\(count) people from other companies read \(place)")
      }
    case .firstPost:
      return String(
        localized:
          "First post from Xinu Bot in \(place). Your bots may then draft and, after your approval, post there from now on"
      )
    case .readers:
      guard let count = fact.count else { return fact.text }
      return count == 1
        ? String(localized: "1 other person reads \(place)")
        : String(localized: "\(count) other people read \(place)")
    case .unknown: return fact.text
    }
  }

  /// The warnings that no fact says already. They hold each grave fact in words, for an app that does not know facts.
  static func others(_ warnings: [String]?, beside facts: [DraftFact]?) -> [String] {
    let said = Set((facts ?? []).map(\.text))
    return (warnings ?? []).filter { !said.contains($0) }
  }
}
