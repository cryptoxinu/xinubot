import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A message to somebody else, before it goes. DraftSend adds Send as a part.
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

    /// From whom it goes: the name and the whole address that are signed, or else what the owner calls the account. Its
    /// number says nothing to them.
    var from: String? {
      if case .mail(let mail) = draft.target, let from = mail.from {
        return [from.name, from.address].compactMap(\.self).filter { !$0.isEmpty }
          .joined(separator: "\n")
      }
      return draft.x?.handle ?? draft.accountName.flatMap { $0.isEmpty ? nil : $0 }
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
    if let after = AfterSend(model.draft, status) {
      return after.actions(by: .init(model.draft))
    }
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
    // One editor for one card: a new revision from elsewhere must not take away what the owner is typing.
    DraftEditor(model: model, context: context).id(model.card.id)
  }
}

/// The people and the subject of a message, the same for mail, Slack, texts and posts.
struct Addressed {
  var to: [String]
  var copies: [String] = []
  var hidden: [String] = []
  var subject: String?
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
      attachments = mail.attachments
    case .slack(let slack):
      kind = "Slack"
      symbol = "number"
      to = [slack.conversation]
      attachments = slack.attachments
    case .text(let text):
      kind = "Text"
      symbol = "message"
      to = text.participants
      attachments = text.attachments
    case .x(let post):
      kind = "X"
      symbol = "quote.bubble"
      // Everybody reads a post. Whom it answers stands above it with what they wrote.
      to = []
      attachments = post.attachments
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
          state: after, by: .init(model.draft), stage: context.stage, now: context.status.now,
          uncertain: model.draft.mayHaveGone != nil || !model.draft.earlier.isEmpty)
      }
      VStack(alignment: .leading, spacing: 0) {
        if let subject = target.subject, !subject.isEmpty {
          Text(MarkedText.attributed(subject)).font(Letters.message.semibold).exactly()
        }
        if let from = model.from { AddressRow("From", MarkedText.attributed(from)) }
        if !target.to.allSatisfy(\.isEmpty) {
          people("To", target.to, id: "to")
        }
        if !target.copies.isEmpty {
          people("Copy", target.copies, id: "copy")
        }
        if !target.hidden.isEmpty {
          people("Hidden copy", target.hidden, id: "hidden")
        }
        let count = target.to.count + target.copies.count + target.hidden.count
        if count > 1, !target.to.contains(where: \.isEmpty) {
          Text(verbatim: ActionWords.oneYes(count)).font(Letters.second)
            .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
            .padding(.top, Space.s)
        }
      }
      if let facts = model.draft.facts, !facts.isEmpty { DraftFacts(facts: facts) }
      if let x = model.draft.x {
        DraftOnXView(draft: model.draft, x: x, limit: context.isInTalk ? Self.inTalk : nil) {
          isCut = $0
        }
      } else {
        Paragraphs(text: model.draft.text, limit: context.isInTalk ? Self.inTalk : nil) {
          isCut = $0
        }
      }
      if model.draft.withSignature, let block = DraftSend.signature(model.draft.lint) {
        Text(MarkedText.attributed(block)).exactly().font(Letters.message)
      }
      if model.draft.settles != nil, model.draft.text.isEmpty, let fallback = model.card.fallback {
        Text(MarkedText.attributed(fallback)).exactly()
      }
      if isCut {
        QuietAction(to: Text("Read all of it"), id: "draft.more", action: context.open)
      }
      // Two names can stand for the same bytes, and each of them is a file that goes.
      ForEach(Array(target.attachments.enumerated()), id: \.offset) { _, file in
        FileRow(file: ShownFile(file), stage: context.stage)
      }
      if DraftNotes.has(model.draft) { DraftNotes(draft: model.draft) }
      DraftPeople(model: model, context: context)
      DraftWay(model: model, context: context)
    }
  }

  @ViewBuilder
  private func people(_ label: LocalizedStringKey, _ handles: [String], id: String) -> some View {
    let people = model.draft.names(handles)
    if FirstOfMany.isLong(people) {
      FactRow(Text(label)) { FirstOfMany(people, id: "draft.people.\(id)") }
        .accessibilityElement(children: .contain)
    } else {
      AddressRow(label, MarkedText.attributed(people.joined(separator: "\n")))
    }
  }
}

extension DraftCard {
  /// The whole address, always, with the name beside it.
  fileprivate func names(_ handles: [String]) -> [String] {
    handles.map { handle in
      let name = recipients.first { $0.handle == handle }?.name
      return name.map { "\($0)\n\(handle)" } ?? handle
    }
  }
}

/// Everything about a draft that the owner should know before it goes, one line each.
struct DraftNotes: View {
  let draft: DraftCard

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(Self.saidByMac(draft).enumerated()), id: \.offset) { _, line in
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Text(verbatim: line), tint: Tint.danger)
      }
      ForEach(Array(Self.flags(draft).enumerated()), id: \.offset) { _, flag in
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Self.line(flag, in: draft),
          tint: Tint.danger)
      }
      if !draft.earlier.isEmpty {
        NoteLine(
          symbol: "exclamationmark.triangle.fill", text: Text("An earlier copy may have gone"),
          tint: Tint.danger)
      }
      if let canSend = Self.hindrance(draft) {
        NoteLine(symbol: "paperplane", text: Text(Self.words(canSend, on: draft.byHand)))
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
      if let why = draft.noGrant {
        NoteLine(symbol: "person", text: Text(Self.words(why)))
      } else if draft.grantMaySend {
        NoteLine(symbol: "clock.arrow.circlepath", text: Text("A permission you gave covers this"))
      }
    }
  }

  /// Whether two addresses are one person stands below as a question, and not here as well.
  static func flags(_ draft: DraftCard) -> [DraftFlag] {
    draft.samePerson == nil ? draft.flags : draft.flags.filter { $0 != .samePerson }
  }

  /// In the daemon's own words: that older data brought it back and it may have gone since, why a message that the owner had
  /// sent is here again, and which signs in it are not what they look like.
  static func saidByMac(_ draft: DraftCard) -> [String] {
    [draft.mayHaveGone, draft.notSent].compactMap(\.self)
      + DraftFacts.others(draft.warnings, beside: draft.facts)
  }

  /// What stands in its way before the owner sends it. After that the card says above what it waits for.
  static func hindrance(_ draft: DraftCard) -> CanSend? {
    draft.canSend == .ok || draft.undoUntil != nil ? nil : draft.canSend
  }

  /// Whether there is anything to say, so that nothing leaves an empty space.
  static func has(_ draft: DraftCard) -> Bool {
    !saidByMac(draft).isEmpty || !flags(draft).isEmpty || !draft.earlier.isEmpty
      || draft.noGrant != nil || !draft.voiceReason.isEmpty
      || draft.grantMaySend || hindrance(draft) != nil
      || !DraftJSON.lint(draft.lint).isEmpty || !draft.claims.compactMap(DraftJSON.claim).isEmpty
  }

  /// The daemon's own words for this draft, with the time or the figure in them. Without them what the flag means.
  static func line(_ flag: DraftFlag, in draft: DraftCard) -> Text {
    note(flag, in: draft).map { Text(verbatim: $0) } ?? Text(words(flag))
  }
  static func note(_ flag: DraftFlag, in draft: DraftCard) -> String? {
    draft.notes?.first { $0.flag == flag && !$0.text.isEmpty }?.text
  }

  static func words(_ flag: DraftFlag) -> LocalizedStringResource {
    switch flag {
    case .firstContact: "You have never written to this address"
    case .tainted: "The bot had read text from outside when it wrote this"
    case .unknownAudience: "It is not known how you speak with this person"
    case .crossSpace: "This uses something from another space"
    case .otherLanguage: "I cannot check the style in this language"
    case .samePerson: "This new address has the name of somebody you know"
    case .claimOpen: "A figure does not match, or a fact is missing"
    case .youReplied: "You have answered this conversation yourself since then"
    case .threadMoved: "New messages came in since this was written"
    case .otherDraft: "There is another draft for this conversation"
    case .rough: "This is a rough draft. Read it before you use it"
    case .answersElsewhere: "This mail asks for answers at another address than its sender's"
    case .fromOutside: "Only a text from outside has named somebody who gets this"
    case .unknown(let name): "Note: \(name)"
    }
  }

  /// Why a permission to send does not cover this one.
  static func words(_ why: NoGrant) -> LocalizedStringKey {
    switch why {
    case .lint: "It does not sound like you yet, so only you can let it go"
    case .exemplars: "This voice has too few messages of yours, so only you can let it go"
    case .language: "I cannot check the style in this language, so only you can let it go"
    case .claim: "A figure or a fact is open, so only you can let it go"
    case .samePerson: "Say first whether you know this person"
    case .otherDraft: "There is another draft for this conversation, so only you can let it go"
    case .answersElsewhere: "This mail asks for answers elsewhere, so only you can let it go"
    case .fromOutside:
      "Only a text from outside named somebody who gets this, so only you can let it go"
    case .mayHaveGone: "It may have gone before, so only you can let it go"
    case .public: "Everybody can read a post on X, so you see each one before it goes"
    case .unknown: "Only you can let this one go"
    }
  }

  static func words(_ state: CanSend, on way: ByHand? = nil) -> LocalizedStringKey {
    switch state {
    case .copyOnly where way == .x:
      "Only you can do this on X. The button opens its page, filled in"
    case .hostLocked: "Your Mac is locked. Once you send this, it waits until you unlock it"
    case .permissionMissing: "Your Mac needs a permission to send this"
    case .replyWindow: "The time for an answer here has passed"
    case .outOfScope, .noRight: "This account may not write here"
    case .switchedOff: "Sending is switched off for this account"
    case .tooLarge:
      "This is too large to go from here. Edit the draft and take out a file, or send it by hand"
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
  @State private var typing: DraftTyping
  /// What is not saved outlives a lock and an end of the app.
  @State private var half: HalfWritten
  @State private var hasRead = false

  init(model: DraftModule.Model, context: CardContext) {
    self.model = model
    self.context = context
    _typing = State(initialValue: DraftTyping(model.draft))
    _half = State(initialValue: HalfWritten(context))
  }

  private var mail: MailTarget? {
    if case .mail(let mail) = model.draft.target { mail } else { nil }
  }

  private var canEdit: Bool { model.isEditable && context.isOpen }

  // JSONObject compares strings by canonical equivalence. A change of X bytes alone also needs a write.
  private struct Edits: Equatable {
    let words: JSONObject?
    let post: Data?
  }

  private var edits: Edits {
    Edits(words: typing.kept, post: model.draft.x == nil ? nil : Data(typing.now.text.utf8))
  }

  var body: some View {
    // A queued answer switches the editor to the card and back. Observe both together.
    content
      .onChange(of: model.draft) { _, draft in typing.meet(draft) }
      .onChange(of: hasRead ? context.status.refusedEdit : nil, initial: true) { _, _ in
        typing = typing.afterRefusal(context.status)
      }
      .onChange(of: edits) { _, edits in half.keep(edits.words) }
  }

  @ViewBuilder private var content: some View {
    if canEdit {
      VStack(alignment: .leading, spacing: Space.l) {
        if let from = model.from { AddressRow("From", MarkedText.attributed(from)) }
        if let mail {
          entry("To", $typing.now.to).plainAddress()
          entry("Copy", $typing.now.copies).plainAddress()
          entry("Hidden copy", $typing.now.hidden).plainAddress()
          if mail.replyTo == nil {
            entry("Subject", $typing.now.subject)
          } else {
            AddressRow("Subject", MarkedText.attributed(mail.subject))
          }
        } else if let x = model.draft.x {
          XHead(x: x)
        } else {
          DraftHead(draft: model.draft)
        }
        if let facts = model.draft.facts, !facts.isEmpty { DraftFacts(facts: facts) }
        TextField("Text", text: $typing.now.text, axis: .vertical).lineLimit(6...).entryLook()
          .accessibilityIdentifier("draft.text")
        if let block = DraftSend.signature(model.draft.lint) {
          CheckLine(Text("With your signature"), isOn: $typing.now.withSignature)
            .accessibilityIdentifier("draft.signature")
            .onChange(of: typing.now.withSignature) { _, on in
              guard on != model.draft.withSignature else { return }
              context.perform(
                model.card.answer(
                  "signature", ["rev": .integer(Int64(model.draft.rev)), "on": .bool(on)]))
            }
          if typing.now.withSignature {
            Text(MarkedText.attributed(block)).exactly().font(Letters.message)
          }
        }
        files
        if typing.afterRefusal(context.status).needsXReview(model.draft) {
          NoteLine(symbol: "arrow.clockwise", text: Text("Save changes to review this post again."))
        } else if hasRead, let x = model.draft.x {
          XSays(x: x)
        }
        DraftNotes(draft: model.draft)
        DraftPeople(model: model, context: context)
        DraftWay(model: model, context: context)
        if typing.isBehind {
          NoteLine(
            symbol: "arrow.triangle.2.circlepath", text: Text(DraftTyping.behind), tint: Tint.danger
          )
          .accessibilityIdentifier("draft.behind")
        }
        let actions = hasRead ? editorActions : []
        Pill(
          "Save changes", actions.contains { $0.style == .main } ? .pale : .main,
          size: .large, id: "draft.save"
        ) {
          if typing.isX {
            typing.saveOnX(model, context.status, on: context.stage)
          } else if let edit = typing.edit(model, context.status) {
            context.perform(edit)
          }
        }
        .disabled(
          !hasRead || !typing.isChanged(model.draft)
            || (typing.isX && context.stage.busy.contains(model.card.id)))
        context.draftActions(actions)
      }
      .task {
        if let before = await half.read() { typing.goOn(from: before) }
        half.keep(typing.kept)
        hasRead = true
      }
    } else {
      DraftView(model: model, context: context)
    }
  }

  /// Each file can be taken out, and put back until the changes are saved.
  @ViewBuilder private var files: some View {
    ForEach(Array(typing.filesLeft.enumerated()), id: \.offset) { at, file in
      VStack(alignment: .leading, spacing: Space.xs) {
        FileRow(file: ShownFile(file), stage: context.stage)
        WordButton("Take out", id: "draft.file.out.\(at)") { typing.takeOut(file) }
          .accessibilityLabel(Text("Take out \(file.name)"))
      }
    }
    ForEach(Array(typing.now.without.enumerated()), id: \.offset) { at, file in
      HStack(alignment: .firstTextBaseline, spacing: Space.l) {
        Text(MarkedText.attributed(String(localized: "\(file.name) does not go along"))).exactly()
          .font(Letters.small).foregroundStyle(Tint.text2)
        Spacer(minLength: 0)
        WordButton("Put back", id: "draft.file.back.\(at)") { typing.putBack(file) }
          .accessibilityLabel(Text("Put back \(file.name)"))
      }
    }
  }

  private func entry(_ name: LocalizedStringKey, _ value: Binding<String>) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(name).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      TextField(name, text: value, prompt: Text("None"), axis: .vertical)
        .takesClicks(down: Space.xs).textFieldStyle(.plain)
      Hairline()
    }
  }

  private var editorActions: [CardAction] {
    var status = context.status
    status.fillsInMessages = context.stage.host.fillsInMessages
    return typing.actions(model.card, status, catalog: context.stage.catalog)
  }
}

extension DraftTyping {
  /// A tap that Stage would drop cannot count as a retry. Start perform on this same main-actor
  /// turn so the card is busy before another tap can change the submission.
  @MainActor @discardableResult
  mutating func saveOnX(
    _ model: DraftModule.Model, _ status: CardStatus, on stage: Stage
  ) -> Task<Void, Never>? {
    guard !stage.busy.contains(model.card.id), let effect = edit(model, status) else { return nil }
    return Task.immediate { await stage.perform(effect, card: model.card) }
  }

  mutating func edit(_ model: DraftModule.Model, _ status: CardStatus) -> ActionEffect? {
    // A tap can see the refusal before the editor's onChange has reconciled it.
    self = afterRefusal(status)
    submitting(rev: model.draft.rev, after: status.refusedEdit?.id)
    if case .x = model.draft.target, !isChanged(model.draft) || now.text.isEmpty { return nil }
    var fields: JSONObject = [
      "rev": .integer(Int64(model.draft.rev)), "text": .string(now.text),
    ]
    let changed = target(of: model.draft)
    if changed != model.draft.target, let data = try? JSONEncoder().encode(changed),
      let value = try? JSONDecoder().decode(JSONValue.self, from: data)
    {
      fields["target"] = value
      if case .mail(let mail) = changed, mail.replyTo == nil {
        fields["subject"] = .string(now.subject)
      }
    }
    return model.card.answer("edit", fields)
  }
}

private struct DraftHead: View {
  let draft: DraftCard

  var body: some View {
    let people = draft.names(Addressed(draft.target).to)
    FieldLine("To", people.joined(separator: "\n"))
  }
}

extension View {
  fileprivate func plainAddress() -> some View { autocorrectionDisabled() }
}
