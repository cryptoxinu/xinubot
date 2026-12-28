import XinuProtocol

enum InboxRow: Identifiable {
  case card(CardRecord)
  case suggestions(Int)

  /// Only the link to the suggestions without a card has no card id.
  var id: CardId? {
    if case .card(let card) = self { card.id } else { nil }
  }
}

extension Suggestions {
  /// The roster has already ordered the cards by kind and expiry. Only proposals change places.
  /// The link to the rest stands where the most wanted of them would stand.
  func inbox(_ cards: [CardRecord]) -> [InboxRow] {
    let rest = alone(beside: cards)
    let before = cards.prefix { card in
      switch card.body {
      case .proposal, .mandate, .errand, .call, .grantRenewal, .notice: false
      default: true
      }
    }
    let proposals = cards[before.endIndex...].prefix { $0.kind == CardKind.proposal.rawValue }
    var ranked = proposals.map { card in
      (row: InboxRow.card(card), count: match(card).map(Self.wanted) ?? 0)
    }
    if let top = rest.first {
      ranked.append((.suggestions(rest.count), Self.wanted(top)))
    }
    let rows = ranked.sorted { $0.count > $1.count }.map(\.row)
    let after = cards[proposals.endIndex...].map(InboxRow.card)
    return before.map(InboxRow.card) + rows + after
  }
}
