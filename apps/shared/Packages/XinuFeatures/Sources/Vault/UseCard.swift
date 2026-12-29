import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync
import XinuVerify

/// What a card and its sheet say when a bot wants to use an item of the vault (L82, R-326). No bot sees a value, and none
/// of these words is a bot's own.
enum UseWords {
  /// Which item: its name, and what tells it from another one.
  static func item(_ use: VaultUseShown) -> String {
    let ending = use.hint.ending.map { "ending \($0)" }
    let hint = use.hint.user ?? ending
    return [use.title, hint].compactMap(\.self).filter { !$0.isEmpty }.joined(separator: "\n")
  }

  /// The place as it is signed, without `https://`. `isWhole`: this line says all of it.
  static func site(_ target: JSONObject) -> (words: String, isWhole: Bool)? {
    guard let use = vaultUse(target) else { return nil }
    let isWhole = if case .site(let site) = use.place { site.loginUrl == nil } else { false }
    return (VaultWords.name(use.place), isWhole)
  }

  static func always(_ place: VaultPlace) -> String {
    let name = VaultWords.name(place)
    return switch place {
    case .site, .service: "Always at \(name)"
    case .person: "Always for \(name)"
    case .command: "Always for “\(name)”"
    case .document: "Always in a copy of “\(name)”"
    case .reader: "Always let \(name) read it"
    }
  }

  /// The line of the system's own window.
  static func prompt(_ content: ActionContent, always: Bool) -> String {
    let words = ActionWords.prompt(content)
    return always ? "\(words). Later uses there need no question." : words
  }

  /// `isCard`: it pays there.
  static func unseen(_ place: VaultPlace, isCard: Bool = false) -> String {
    switch place {
    case .site where isCard:
      "Xinu Bot types it into the page of the shop and presses the button once. No bot and no model sees it."
    case .site: "Xinu Host types it into the page. No bot and no model sees it."
    case .service: "Xinu Bot puts it into this one request. No bot and no model sees it."
    case .person: "Xinu Bot puts it into this one message. No bot and no model sees it."
    case .command:
      "The command reads it, without any network. The bot hears only how it ended: what it prints or "
        + "writes is thrown away."
    case .document:
      "Xinu Bot writes it into a copy of this file. The copy stays in your vault, and no bot and no model sees it."
    case .reader(let reader) where reader.provider == "local":
      "The AI model on your Mac gets it for this one answer. It does not leave your Mac, and the chat shows only its name."
    case .reader:
      "The AI model of \(VaultWords.name(place)) gets it for this one answer. It leaves your Mac, and \(VaultWords.name(place)) sees it. The chat shows only its name."
    }
  }

  /// Two addresses can look the same, so what the owner keeps the item for stands beside a place that is none of it.
  static func elsewhere(_ use: VaultUseShown) -> String? {
    guard let kept = use.keptFor, !kept.isEmpty else { return nil }
    let names = kept.map(VaultWords.name).formatted(.list(type: .and))
    return "You keep it for \(names). This is another place: \(VaultWords.name(use.place))."
  }
  static let notNow =
    "The vault on your Mac did not answer, so this can only be refused. Ask again later."
  static let stillAsks =
    "This use is allowed. “Always” was not saved, so the next one asks again. You can set it in the vault."
}

/// What the sheet of a use says besides its facts, with the line that ends the questions for this place.
struct UseSheetPart: View {
  @Bindable var model: SigningModel
  let approval: VerifiedApproval
  let bots: [BotFace]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let words = approval.vault.flatMap(UseWords.elsewhere) {
        NoteLine(
          symbol: "exclamationmark.triangle", text: Text(address: MarkedText.attributed(words)),
          tint: Tint.danger
        )
        .accessibilityIdentifier("signing.use.elsewhere")
      }
      if let use = approval.vault {
        Text(UseWords.unseen(use.place, isCard: use.kind == .card)).font(Letters.second)
          .foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
      if let use = approval.vault, let wish = model.usesAfter {
        Toggle(isOn: $model.allowsUsesAfter) {
          Text(address: MarkedText.attributed(UseWords.always(use.place)))
            .font(Letters.message.medium)
        }
        .accessibilityIdentifier("signing.use.always")
        if model.allowsUsesAfter {
          Text(address: MarkedText.attributed(meaning(use, wish))).font(Letters.second)
            .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("signing.use.meaning")
        }
      }
    }
    .padding(.top, Space.l)
    .disabled(model.isSigning || model.isDone)
  }

  /// Every bot and the place that get signed, by name.
  private func meaning(_ use: VaultUseShown, _ wish: VaultWish) -> String {
    let words = VaultWords.sentence(use.kind, wish, all: true) { slug in
      bots.first { $0.slug == slug }?.name ?? slug
    }
    return VaultWords.plain(words)
  }
}
