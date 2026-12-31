import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol

extension DraftCard {
  /// To follow somebody or to like a post: no words go out, and only the owner can do it.
  var actOnX: XByHand? {
    if case .x(let post) = target { post.byHand } else { nil }
  }
}

/// What the card says of a post in words of the app.
enum XWords {
  /// "212 of 280", as X counts. An account that pays may post longer, so above it only the length is said.
  static func length(_ post: XPostView) -> String {
    isTooLong(post) ? "\(post.length) characters" : "\(post.length) of \(post.limit)"
  }
  static func isTooLong(_ post: XPostView) -> Bool { post.length > post.limit }

  /// What became of one post. Nil while it only waits and nothing of its series has gone.
  static func state(_ post: XPostView, hasBegun: Bool) -> LocalizedStringResource? {
    switch post.state {
    case .stands: "It is on X"
    case .going: "On its way"
    case .refused: "X did not take it"
    // The daemon's own word for a lost answer, and any that this version does not know.
    case .unknown: "Nobody knows whether it is on X"
    case .waits: hasBegun ? "Waits" : nil
    }
  }

  static func act(_ act: XByHand) -> String {
    if let name = act.follow { return "Follow @\(name)" }
    return act.like.map { "Like the post \($0)" } ?? ""
  }

  /// Where a link of the text leads, when the text does not say it itself.
  static func leads(_ link: XLink) -> String { "\(link.text) leads to \(link.host)" }
}

/// Each post as it will stand, whom it answers, and what became of it. A long one is said to be long and never cut.
struct DraftOnXView: View {
  let draft: DraftCard
  let x: DraftOnX
  let limit: Int?
  let onCut: (Bool) -> Void
  /// Any of several posts can be shown in part.
  @State private var cut: Set<Int> = []

  var body: some View {
    VStack(alignment: .leading, spacing: Space.card) {
      XHead(x: x)
      if let act = draft.actOnX {
        Text(MarkedText.attributed(XWords.act(act))).font(Letters.message.medium).exactly()
      } else {
        ForEach(Array(x.posts.enumerated()), id: \.offset) { at, post in
          self.post(post, at: at)
        }
      }
      XSays(x: x)
    }
    .onChange(of: cut) { _, now in onCut(!now.isEmpty) }
  }

  private func post(_ post: XPostView, at index: Int) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      if x.posts.count > 1 {
        Text("Post \(index + 1) of \(x.posts.count)").font(Letters.small.medium)
          .foregroundStyle(Tint.text2)
      }
      Paragraphs(text: post.text, limit: limit) {
        if $0 { cut.insert(index) } else { cut.remove(index) }
      }
      Text(verbatim: XWords.length(post)).font(Letters.small).monospacedDigit()
        .foregroundStyle(XWords.isTooLong(post) ? Tint.danger : Tint.text2)
        .accessibilityLabel(
          Text(
            verbatim: XWords.isTooLong(post)
              ? XWords.length(post) : "\(XWords.length(post)) characters"))
      ForEach(Array(post.links.enumerated()), id: \.offset) { _, link in
        NoteLine(symbol: "link", text: Text(MarkedText.attributed(XWords.leads(link))))
      }
      if let state = XWords.state(post, hasBegun: x.posts.contains { $0.state != .waits }) {
        NoteLine(
          symbol: post.state == .stands ? "checkmark.circle" : "clock", text: Text(state))
      }
      if let url = post.url {
        Text(address: url).font(Letters.small).foregroundStyle(Tint.text2).textSelection(.enabled)
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("draft.post.\(index)")
  }
}

/// What stands at X already: the post that is answered, or the words that are corrected.
struct XHead: View {
  let x: DraftOnX

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let post = x.answers { quoted("Answers @\(post.author)", post.text, "draft.x.answers") }
      if let post = x.was { quoted("It says now", post.text, "draft.x.was") }
    }
  }

  /// Somebody else may have written it, so it is set apart from the owner's own words and its hidden signs are shown.
  private func quoted(_ title: String, _ words: String, _ id: String) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(MarkedText.attributed(title)).font(Letters.small.medium).foregroundStyle(Tint.text2)
      Text(MarkedText.attributed(words)).font(Letters.second).exactly()
    }
    .padding(Space.m).frame(maxWidth: .infinity, alignment: .leading).ground(.bubble)
    .accessibilityElement(children: .combine).accessibilityIdentifier(id)
  }
}

/// What X would refuse or may refuse, what holds the draft, and the price once it is worth a word.
struct XSays: View {
  let x: DraftOnX

  var body: some View {
    ForEach(Array(x.says.enumerated()), id: \.offset) { _, line in
      NoteLine(
        symbol: "exclamationmark.triangle.fill", text: Text(verbatim: line), tint: Tint.danger)
    }
    if let price = x.priceMicro {
      NoteLine(symbol: "dollarsign.circle", text: Text("Posting it costs \(Money.words(price))"))
    }
  }
}

/// After a restore nothing goes out on X until the owner has looked, so this is the only way on.
enum DraftXLook: CardPart {
  static let id = "drafts.x_look"
  static let kind = CardKind.draft

  static func actions(_ card: CardRecord, _ status: CardStatus) -> [CardAction] {
    guard case .draft(let draft) = card.body, draft.x?.mustLook == true,
      case .x(let post) = draft.target, AfterSend(draft, status) == nil,
      [.open, .prepared].contains(status.draft ?? draft.state)
    else { return [] }
    return [
      CardAction(
        id: id, title: "Look at my posts", style: .main, effect: XLookSurface.open(post.account))
    ]
  }
}
