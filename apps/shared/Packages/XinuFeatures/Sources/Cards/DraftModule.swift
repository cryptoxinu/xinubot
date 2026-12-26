import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A message to somebody else, before it goes. Lane L13b adds Send as a part.
public enum DraftModule: CardModule {
  public static let kind = CardKind.draft

  public struct Model: Sendable {
    let card: CardRecord
    let draft: DraftCard

    /// It can still change.
    var isEditable: Bool {
      draft.settles == nil && draft.undoUntil == nil && draft.held != true
        && (draft.state == .open || draft.state == .prepared)
    }
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .draft(let body) = card.body else { throw WrongBody() }
    return Model(card: card, draft: body)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    let reopen = CardAction(
      id: "reopen", title: "Reopen", style: .main,
      effect: .answer(CardAnswerBody(action: "reopen")), afterExpiry: true)
    if let after = AfterSend(model.draft, status) { return after.actions }
    let state = status.draft ?? model.draft.state
    guard state == .open || state == .prepared else {
      return state == .expired ? [reopen] : []
    }
    return [
      CardAction(
        id: "edit", title: "Edit",
        effect: .open(surface: Stage.cardSurface, ["id": model.card.id])),
      CardAction(
        id: "discard", title: "Discard", style: .destructive,
        effect: .answer(
          CardAnswerBody(action: "discard", ["rev": .integer(Int64(model.draft.rev))])),
        confirm: "Discard this draft?"),
      reopen,
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    DraftView(model: model, context: context)
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    // A new revision from the other device starts a new editor, so its text is never written over unseen.
    DraftEditor(model: model, context: context).id(model.draft.rev)
  }
}

/// The people and the subject of a message, the same for mail, Slack and texts.
struct Addressed {
  var to: [String]
  var copies: [String] = []
  var hidden: [String] = []
  var subject: String?
  var account: String
  var attachments: [SignedAttachment]
  let kind: LocalizedStringKey
  let symbol: String

  init(_ target: SendTarget) {
    switch target {
    case .mail(let mail):
      kind = "Mail"
      symbol = "envelope"
      to = mail.to
      copies = mail.cc
      hidden = mail.bcc
      subject = mail.subject
      account = mail.account
      attachments = mail.attachments
    case .slack(let slack):
      kind = "Slack"
      symbol = "number"
      to = [slack.conversation]
      account = slack.account
      attachments = slack.attachments
    case .text(let text):
      kind = "Text"
      symbol = "message"
      to = text.participants
      account = text.account
      attachments = text.attachments
    }
  }
}

private struct DraftView: View {
  let model: DraftModule.Model
  let context: CardContext
  @State private var isCut = false
  private static let inTalk = 6

  var body: some View {
    let target = Addressed(model.draft.target)
    VStack(alignment: .leading, spacing: Space.card) {
      HStack(spacing: Space.s) {
        Tile(target.symbol, isSmall: true)
        Text(target.kind).font(Letters.second.medium)
      }
      .accessibilityElement(children: .combine)
      if let after = AfterSend(model.draft, context.status) {
        AfterSendLine(
          state: after, thisDevice: (context.stage.host as? Workspace)?.deviceId,
          now: context.status.now)
      }
      VStack(alignment: .leading, spacing: 0) {
        if let subject = target.subject, !subject.isEmpty {
          Text(MarkedText.attributed(subject)).font(Letters.message.semibold).exactly()
        }
        AddressRow("From", MarkedText.attributed(target.account))
        AddressRow("To", MarkedText.attributed(names(target.to)))
        if !target.copies.isEmpty {
          AddressRow("Copy", MarkedText.attributed(names(target.copies)))
        }
        if !target.hidden.isEmpty {
          AddressRow("Hidden copy", MarkedText.attributed(names(target.hidden)))
        }
      }
      Paragraphs(text: model.draft.text, limit: context.isInTalk ? Self.inTalk : nil) {
        isCut = $0
      }
      if isCut {
        QuietAction(to: Text("Read all of it"), id: "draft.more", action: context.open)
      }
      ForEach(target.attachments, id: \.sha256) {
        FileRow(file: ShownFile($0), stage: context.stage)
      }
      if DraftNotes.has(model.draft) { DraftNotes(draft: model.draft) }
    }
  }

  /// The whole address, always, with the name beside it.
  private func names(_ handles: [String]) -> String {
    handles.map { handle in
      let name = model.draft.recipients.first { $0.handle == handle }?.name
      return name.map { "\($0)\n\(handle)" } ?? handle
    }
    .joined(separator: "\n")
  }
}

/// Everything about a draft that the owner should know before it goes, one line each.
struct DraftNotes: View {
  let draft: DraftCard

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(draft.flags.enumerated()), id: \.offset) { _, flag in
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Text(Self.words(flag)), tint: Tint.danger)
      }
      if !draft.earlier.isEmpty {
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Text("An earlier copy may have gone"),
          tint: Tint.danger)
      }
      if let canSend = draft.canSend, canSend != .ok {
        NoteLine(symbol: "paperplane", text: Text(Self.words(canSend)))
      }
      ForEach(Array(DraftJSON.lint(draft.lint).enumerated()), id: \.offset) { _, line in
        NoteLine(symbol: "textformat.abc.dottedunderline", text: Text(line))
      }
      ForEach(Array(draft.claims.compactMap(DraftJSON.claim).enumerated()), id: \.offset) {
        _, line in
        NoteLine(symbol: "number", text: Text(line))
      }
      if !draft.voiceReason.isEmpty {
        NoteLine(
          symbol: "quote.bubble",
          text: Text("Voice: \(Words.space(draft.voice)), \(draft.voiceReason)"))
      }
      if draft.grantMaySend {
        NoteLine(symbol: "clock.arrow.circlepath", text: Text("A permission you gave covers this"))
      }
    }
  }

  /// Whether there is anything to say, so that nothing leaves an empty space.
  static func has(_ draft: DraftCard) -> Bool {
    !draft.flags.isEmpty || !draft.earlier.isEmpty || !draft.voiceReason.isEmpty
      || draft.grantMaySend || draft.canSend.map { $0 != .ok } ?? false
      || !DraftJSON.lint(draft.lint).isEmpty || !draft.claims.compactMap(DraftJSON.claim).isEmpty
  }

  static func words(_ flag: DraftFlag) -> LocalizedStringKey {
    switch flag {
    case .firstContact: "You have never written to this address"
    case .tainted: "The bot had read text from outside when it wrote this"
    case .unknownAudience: "It is not known how you speak with this person"
    case .crossSpace: "This uses something from another space"
    case .otherLanguage: "This is not the language of the conversation"
    case .samePerson: "This new address has the name of somebody you know"
    case .claimOpen: "A figure does not match, or a fact is missing"
    case .youReplied: "You have answered this conversation yourself since then"
    case .threadMoved: "New messages came in since this was written"
    case .otherDraft: "There is another draft for this conversation"
    case .unknown(let name): "Note: \(name)"
    }
  }

  static func words(_ state: CanSend) -> LocalizedStringKey {
    switch state {
    case .hostLocked: "Your Mac has to be unlocked to send this"
    case .permissionMissing: "Your Mac needs a permission to send this"
    case .replyWindow: "The time for an answer here has passed"
    case .outOfScope, .noRight: "This account may not write here"
    case .copyOnly, .unsupported: "This can only be copied and sent by hand"
    default: "This cannot be sent from here"
    }
  }
}

/// Lint result and claims come as free JSON. What can be read is shown; the rest is left out.
enum DraftJSON {
  static func lint(_ value: JSONValue) -> [String] {
    guard case .object(let report) = value, case .array(let failures)? = report["failures"]
    else { return [] }
    return failures.compactMap { failure in
      guard case .object(let fields) = failure, case .string(let found)? = fields["found"]
      else { return nil }
      if case .string(let want)? = fields["want"], !want.isEmpty { return "“\(found)”: \(want)" }
      return "Not your style: “\(found)”"
    }
  }

  static func claim(_ value: JSONValue) -> String? {
    guard case .object(let fields) = value else { return nil }
    if case .string(let missing)? = fields["missing"] { return "Missing: \(missing)" }
    let parts = ["name", "metric", "value", "unit", "date"].compactMap { key in
      fields[key].flatMap(ActionWords.value)
    }
    return parts.isEmpty ? nil : parts.joined(separator: " ")
  }
}

/// Changes go as one edit with the revision they were made on. They are kept in the outbox like every answer.
private struct DraftEditor: View {
  let model: DraftModule.Model
  let context: CardContext
  @State private var text: String
  @State private var subject: String
  @State private var to: String
  @State private var copies: String
  @State private var withSignature: Bool

  init(model: DraftModule.Model, context: CardContext) {
    self.model = model
    self.context = context
    let target = Addressed(model.draft.target)
    _text = State(initialValue: model.draft.text)
    _subject = State(initialValue: target.subject ?? "")
    _to = State(initialValue: target.to.joined(separator: ", "))
    _copies = State(initialValue: target.copies.joined(separator: ", "))
    _withSignature = State(initialValue: model.draft.withSignature)
  }

  private var mail: MailTarget? {
    if case .mail(let mail) = model.draft.target { mail } else { nil }
  }

  private var canEdit: Bool { model.isEditable && context.isOpen }

  var body: some View {
    if canEdit {
      VStack(alignment: .leading, spacing: Space.l) {
        if mail != nil {
          entry("To", $to).plainAddress()
          entry("Copy", $copies).plainAddress()
          entry("Subject", $subject)
        } else {
          DraftHead(draft: model.draft)
        }
        TextField("Text", text: $text, axis: .vertical).lineLimit(6...).entryLook()
          .accessibilityIdentifier("draft.text")
        Toggle("With your signature", isOn: $withSignature)
          .accessibilityIdentifier("draft.signature")
          .onChange(of: withSignature) { _, on in
            guard on != model.draft.withSignature else { return }
            context.perform(
              model.card.answer(
                "signature", ["rev": .integer(Int64(model.draft.rev)), "on": .bool(on)]))
          }
        ForEach(Addressed(model.draft.target).attachments, id: \.sha256) {
          FileRow(file: ShownFile($0), stage: context.stage)
        }
        DraftNotes(draft: model.draft)
        Pill("Save changes", size: .large, id: "draft.save") { save() }.disabled(!isChanged)
      }
    } else {
      DraftView(model: model, context: context)
    }
  }

  private func entry(_ name: LocalizedStringKey, _ value: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      TextField(name, text: value, prompt: Text("None"), axis: .vertical).textFieldStyle(.plain)
      Hairline()
    }
  }

  private var newTarget: SendTarget? {
    guard var mail else { return nil }
    mail.to = Self.list(to)
    mail.cc = Self.list(copies)
    mail.subject = subject
    return .mail(mail)
  }

  private var isChanged: Bool {
    text != model.draft.text || (newTarget.map { $0 != model.draft.target } ?? false)
  }

  private static func list(_ text: String) -> [String] {
    text.split(whereSeparator: { ",;\n".contains($0) }).map {
      $0.trimmingCharacters(in: .whitespaces)
    }
    .filter { !$0.isEmpty }
  }

  private func save() {
    var fields: JSONObject = ["rev": .integer(Int64(model.draft.rev)), "text": .string(text)]
    if let target = newTarget, target != model.draft.target,
      let data = try? JSONEncoder().encode(target),
      let value = try? JSONDecoder().decode(JSONValue.self, from: data)
    {
      fields["target"] = value
      fields["subject"] = .string(subject)
    }
    context.perform(model.card.answer("edit", fields))
  }
}

private struct DraftHead: View {
  let draft: DraftCard

  var body: some View { FieldLine("To", Addressed(draft.target).to.joined(separator: "\n")) }
}

extension View {
  fileprivate func plainAddress() -> some View { autocorrectionDisabled() }
}
