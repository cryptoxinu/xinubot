import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// A bot asks for something secret. What the owner types goes into the vault from this device. The bot gets a stand-in,
/// and no answer, message or unsent text ever has the words.
public enum SecretFormModule: CardModule {
  public static let kind = CardKind.secretForm

  public static func model(_ card: CardRecord) throws -> SecretFormCard {
    guard case .secretForm(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: SecretFormCard, _ status: CardStatus) -> [CardAction] {
    guard status.state == .open else { return [] }
    return [
      CardAction(
        id: "decline", title: "Not now", effect: .answer(CardAnswerBody(action: "decline"))),
      CardAction(
        id: "fill", title: "Fill in", style: .main, effect: .open(surface: Stage.cardSurface, [:])),
    ]
  }

  public static func row(_ model: SecretFormCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.card) {
      SecretFormHead(form: model, bot: context.bot.name)
    }
  }

  public static func detail(_ model: SecretFormCard, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.l) {
      SecretFormHead(form: model, bot: context.bot.name)
      if context.isOpen, model.saved == nil {
        SecretFormFields(form: model, cardId: context.card.id) { context.stage.open(nil) }
      }
    }
  }
}

private struct SecretFormHead: View {
  let form: SecretFormCard
  let bot: String

  @Environment(VaultDesk.self) private var desk: VaultDesk?

  var body: some View {
    TileRow(
      "lock", title: Text(verbatim: form.saved?.title ?? VaultWords.kind(form.itemKind)),
      line: Text(verbatim: line).exactly())
    if form.outside == true, form.saved == nil {
      NoteLine(
        symbol: "globe",
        text: Text(
          exactly:
            "\(bot) asks for this after reading something from outside. Fill it in only if you expected it."
        ))
    }
  }

  /// The words of the bot always stand as its words, so that no reason can pass for one of ours (VK-12).
  private var line: String {
    guard let saved = form.saved else { return VaultWords.asks(bot, form.why) }
    return ["It is in your vault.", VaultWords.leftOut(desk?.leftOut[saved.item], saved.kind)]
      .compactMap(\.self).joined(separator: " ")
  }
}

private struct SecretFormFields: View {
  let form: SecretFormCard
  let cardId: CardId
  let done: () -> Void
  @State private var typed = Typed()
  @State private var isSaving = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.isTryOut) private var isTryOut

  private var fields: [VaultWords.FieldRow] {
    form.fields.map { VaultWords.FieldRow(name: $0.name, isSecret: $0.secret) }
  }

  var body: some View {
    if isTryOut {
      Text(verbatim: VaultWords.notInTryOut).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("form.try_out")
    } else {
      entry
    }
  }

  @ViewBuilder private var entry: some View {
    MaskedFields(fields: fields, id: "form", typed: $typed, isLogin: form.itemKind == .login)
    Text(verbatim: VaultWords.whatBotsSee(form.itemKind, fields))
      .font(Letters.small).foregroundStyle(Tint.text2)
    if let problem {
      Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
        .accessibilityIdentifier("form.problem")
    }
    Pill("Save", size: .large, id: "form.save", action: save)
      .disabled(isSaving || desk == nil || !typed.hasSecret(fields))
  }

  private func save() {
    guard let desk else { return }
    (isSaving, problem) = (true, nil)
    Task {
      defer { isSaving = false }
      do {
        try await desk.save(
          VaultGivenItem(kind: form.itemKind, fields: typed.given(fields), cardId: cardId))
        typed.forget()
        done()
      } catch { problem = Words.problem(error) }
    }
  }
}
