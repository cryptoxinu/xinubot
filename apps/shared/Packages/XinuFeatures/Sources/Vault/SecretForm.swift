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
        id: "fill", title: model.once == nil || model.keeps == true ? "Fill in" : "Sign in",
        style: .main,
        effect: .open(surface: Stage.cardSurface, [:])),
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
      if context.isOpen, let company = model.once {
        SignInOnce(company: company, keeps: model.keeps == true, cardId: context.card.id) {
          context.stage.open(nil)
        }
      } else if context.isOpen, model.saved == nil {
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
      "lock", title: Text(verbatim: title),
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

  private var title: String {
    if let company = form.once {
      return form.keeps == true ? "Key for \(company)" : "Sign in at \(company)"
    }
    return form.saved?.title ?? VaultWords.kind(form.itemKind)
  }

  /// The words of the bot always stand as its words, so that no reason can pass for one of ours (VK-12).
  private var line: String {
    // Code of ours has written these, and no bot.
    if form.once != nil {
      guard form.given == true else { return form.why }
      return form.keeps == true ? VaultWords.keyGiven : VaultWords.onceGiven
    }
    guard let saved = form.saved else { return VaultWords.asks(bot, form.why) }
    return ["It is in your vault.", VaultWords.leftOut(desk?.leftOut[saved.item], saved.kind)]
      .compactMap(\.self).joined(separator: " ")
  }
}

/// The program of a company waits in the bot's own Mac for the code that its page shows. The code goes there and nowhere
/// else. `keeps`: it is the key of a system, which has no page.
private struct SignInOnce: View {
  let company: String
  let keeps: Bool
  let cardId: CardId
  let done: () -> Void
  @State private var code = ""
  @State private var isBusy = false
  @State private var problem: String?
  @Environment(VaultDesk.self) private var desk: VaultDesk?
  @Environment(\.isTryOut) private var isTryOut
  @Environment(\.openURL) private var openURL

  var body: some View {
    if isTryOut {
      Text(verbatim: VaultWords.notInTryOut).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("form.try_out")
    } else {
      Text(verbatim: keeps ? VaultWords.keySteps(company) : VaultWords.onceSteps(company))
        .font(Letters.second).foregroundStyle(Tint.text2)
      if !keeps {
        Pill("Open the page", size: .large, id: "form.page", action: open)
          .disabled(isBusy || desk == nil)
      }
      OnceField(text: $code, keeps ? "Paste the key here" : "Paste the code here") { await hand() }
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("form.problem")
      }
      Pill(keeps ? "Save" : "Hand it over", size: .large, id: "form.hand") { Task { await hand() } }
        .disabled(isBusy || desk == nil || code.isEmpty)
        .onChange(of: desk?.leaves) { code = "" }
        .onDisappear { code = "" }
    }
  }

  private func open() {
    guard let desk else { return }
    Task {
      await run {
        guard let page = try await desk.page(for: cardId) else { throw VaultProblem.needsLink }
        openURL(page)
      }
    }
  }
  private func hand() async {
    guard let desk, !code.isEmpty else { return }
    await run {
      try await desk.hand(code, to: cardId)
      code = ""
      done()
    }
  }
  private func run(_ work: () async throws -> Void) async {
    guard !isBusy else { return }
    (isBusy, problem) = (true, nil)
    defer { isBusy = false }
    do { try await work() } catch { problem = Words.problem(error) }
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
