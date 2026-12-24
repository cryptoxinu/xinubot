import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSeal
import XinuSync
import XinuVerify

/// The only place where the owner signs. It takes no Markdown and no text of a bot as its own words.
struct SigningSheet: View {
  @State private var model: SigningModel
  private let stage: Stage
  private let workspace: Workspace
  private let bots: [BotLook]

  init(
    _ item: SigningItem, stage: Stage, workspace: Workspace, bots: [BotLook],
    close: @escaping () -> Void
  ) {
    _model = State(initialValue: SigningModel(item, workspace: workspace, close: close))
    self.stage = stage
    self.workspace = workspace
    self.bots = bots
  }

  var body: some View {
    Group {
      if Compat.isPhone {
        phone
      } else {
        MacSigning(
          model: model, now: workspace.now,
          canSayNever: workspace.link.isLive && workspace.canApprove
        ) { time in
          SealHead("Xinu Bot", time: time)
        } content: {
          content
        }
      }
    }
    .task { await model.load() }
  }

  private var phone: some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: Space.xl) {
          content
          if !model.isLoading { EndOfSigning(model: model) }
        }
        .padding(.horizontal, Space.l)
        .padding(.top, Space.xl)
        .frame(maxWidth: Size.column, alignment: .leading)
        .frame(maxWidth: .infinity)
      }
      .accessibilityIdentifier("signing.sheet")
      .safeAreaInset(edge: .top, spacing: 0) {
        HStack {
          SealHead("Xinu Bot")
          RoundButton("Close", "xmark", place: .flat, id: "signing.close") { model.dismiss() }
        }
        .padding(.leading, Space.page).background(Tint.raised)
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        SigningBar(model: model) {
          withAnimation(Motion.settle) { scroll.scrollTo(EndOfSigning.id, anchor: .bottom) }
        }
      }
    }
    .background(Tint.raised.ignoresSafeArea())
    .tint(SealTint.seal)
    .interactiveDismissDisabled()
  }

  @ViewBuilder private var content: some View {
    switch model.content {
    case .loading:
      ProgressView("Checking what will be sent").frame(maxWidth: .infinity).padding(Space.xxl)
    case .refused(let why):
      heading("This cannot be signed")
      Text(why)
    case .decision(let approval, let differences):
      let bot = bots.first { $0.slug == approval.content.bot }
      if Compat.isPhone {
        DecisionContent(
          model: model, approval: approval, differences: differences, stage: stage, bot: bot,
          now: workspace.now)
      } else {
        MacDecision(
          model: model, approval: approval, differences: differences, stage: stage, bot: bot,
          now: workspace.now())
      }
    case .renewal(let grants):
      heading("Renew ^[\(grants.count) permission](inflect: true)")
      Text("One signature renews all of them. Anything not listed here ends on its date.")
      ForEach(Array(grants.enumerated()), id: \.offset) { _, grant in
        GrantPanel(
          grant: grant.body, bot: bots.first { $0.slug == grant.body.bot }?.name,
          now: workspace.now())
      }
    case .owner(let body, let change): OwnerContent(body: body, change: change)
    }
  }

  private func heading(_ text: LocalizedStringKey) -> some View {
    Text(text).font(Letters.title).accessibilityAddTraits(.isHeader)
  }
}

private struct OwnerContent: View {
  let request: OwnerBody
  let change: String?

  init(body: OwnerBody, change: String?) {
    request = body
    self.change = change
  }

  var body: some View {
    Text(OwnerWords.title(request)).font(Letters.title)
      .accessibilityAddTraits(.isHeader)
    let fields = OwnerWords.fields(request)
    if !fields.isEmpty { Panel { ForEach(fields) { SignedField(field: $0) } } }
    if let change { DiffView(diff: change) }
    if case .proposal = request, change == nil {
      SheetWarning("The text of this suggestion is not the one that would be signed.")
    }
    ForEach(Array(OwnerWords.automations(request).enumerated()), id: \.offset) { _, item in
      Panel {
        Text(MarkedText.attributed(item.slug)).font(Letters.message.semibold)
        Text(MarkedText.attributed("\(item.bot), version \(item.version)")).font(Letters.second)
        Text(verbatim: item.digest).font(Letters.codeSmall).foregroundStyle(Tint.text2)
      }
    }
  }
}

/// What will happen, to whom, from where, with which words, and why it is asked: in this order.
private struct DecisionContent: View {
  @Bindable var model: SigningModel
  let approval: VerifiedApproval
  let differences: [DraftDifference]
  let stage: Stage
  let bot: BotLook?
  let now: @Sendable () -> Date

  var body: some View {
    let content = approval.content
    Text(ActionWords.title(content)).font(Letters.title)
      .accessibilityAddTraits(.isHeader)
    ForEach(Array(differences.enumerated()), id: \.offset) { _, difference in
      SheetWarning(SigningWords.difference(difference))
    }
    if !approval.earlier.isEmpty {
      EarlierCopies(model: model, approval: approval, stage: stage, now: now())
    }
    Panel {
      ForEach(ActionWords.fields(content.target)) { SignedField(field: $0) }
      HostWarnings(target: content.target)
    }
    Panel {
      if let account = ActionWords.account(content.target) { fact("Account", account) }
      fact("Machine", ActionWords.machine(content.machine))
      fact("Bot", "\(bot?.name ?? content.bot), in \(Words.space(content.space))")
    }
    payload
    let files = ActionWords.attachments(content.target)
    if !files.isEmpty {
      Panel {
        ForEach(files, id: \.sha256) { FileRow(file: ShownFile($0), stage: stage, isWhole: true) }
      }
    }
    Panel {
      if !approval.rule.isEmpty { fact("Asked because of the rule", approval.rule) }
      if let source = approval.taintSource { fact("The bot had read", source) }
      if let disclosure = approval.disclosure { fact("What would leave", disclosure) }
      TimelineView(.periodic(from: .now, by: 20)) { _ in
        fact(
          "Time", Words.timeLeft(until: approval.expiresAt, now: now()) ?? "This request expired")
      }
    }
    if model.standingChoices.count > 1 { howLong }
    if let grant = model.grant {
      PermissionToSign(model: model, grant: grant, bot: bot, now: now())
    }
  }

  @ViewBuilder private var payload: some View {
    if let text = approval.payloadText {
      if !text.isEmpty { SignedPayload(text: text) }
    } else {
      SheetWarning("The content is not text and cannot be shown in full. It can only be denied.")
    }
  }

  private var howLong: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("How long this counts").font(Letters.message.semibold).accessibilityAddTraits(.isHeader)
      ForEach(model.standingChoices, id: \.self) { choice in
        AnswerRow(
          Text(SigningWords.choice(choice)), isPicked: model.choice == choice,
          id: "signing.choice.\(choice.rawValue)"
        ) { model.choice = choice }
      }
    }
  }

  private func fact(_ name: LocalizedStringKey, _ value: String) -> some View {
    SignedField(name: name, value: value)
  }
}

/// Lies below all that gets signed, and tells when it was on screen.
struct EndOfSigning: View {
  static let id = "end"
  let model: SigningModel

  var body: some View {
    Color.clear.frame(height: Size.line).id(Self.id)
      .onScrollVisibilityChange(threshold: 0.5) { model.end(isVisible: $0) }
      .accessibilityHidden(true)
  }
}

/// Look-alike letters in an address of the target.
struct HostWarnings: View {
  let target: JSONObject

  var body: some View {
    ForEach(ActionWords.hosts(target), id: \.self) { host in
      ForEach(Array(Domain.warnings(host).enumerated()), id: \.offset) { _, warning in
        SheetWarning(LinkSheet.words(warning))
      }
    }
  }
}

/// Every letter of what would be sent or written.
struct SignedPayload: View {
  let text: String

  static func isDiff(_ text: String) -> Bool { text.hasPrefix("--- ") || text.hasPrefix("@@") }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Exactly this").font(Letters.caption).foregroundStyle(Tint.text2)
      if Self.isDiff(text) {
        DiffView(diff: text)
      } else {
        Text(MarkedText.attributed(text)).exactly().textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .accessibilityIdentifier("signing.payload")
      }
    }
    .padding(Space.l)
    .ground(.marked)
  }
}

struct EarlierCopies: View {
  let model: SigningModel
  let approval: VerifiedApproval
  let stage: Stage
  let now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      SheetWarning("An earlier copy may have gone. Signing sends it anyway.")
      ForEach(approval.earlier, id: \.id) { copy in
        Text(Words.moment(Date(millis: copy.at), now: now)).font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      if let card = model.item.card {
        QuietButton("Check again", .line, id: "signing.check_again") {
          model.dismiss()
          Task {
            await stage.perform(.answer(CardAnswerBody(action: "check_again")), card: card)
          }
        }
      }
    }
  }
}

/// The permission that is signed together with the act.
struct PermissionToSign: View {
  let model: SigningModel
  let grant: GrantBody
  let bot: BotLook?
  let now: Date

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("The permission you would sign too").font(Letters.message.semibold)
        .accessibilityAddTraits(
          .isHeader)
      GrantPanel(grant: grant, bot: bot?.name, now: now) {
        ForEach([GrantSwitch.tainted, .disclosure], id: \.self) { kind in
          VStack(alignment: .leading, spacing: Space.xs) {
            Toggle(
              GrantWords.sentence(kind),
              isOn: Binding(
                get: { model.covering.contains(kind) }, set: { model.set(kind, $0) })
            )
            .disabled(!model.isOffered(kind))
            .accessibilityIdentifier("signing.covers.\(kind.rawValue)")
            if !model.isOffered(kind) {
              Text("Your rules do not offer this here.").font(Letters.small).foregroundStyle(
                Tint.text2)
            }
          }
        }
      }
    }
  }
}

enum SigningWords {
  static func choice(_ choice: ApprovalDecision) -> LocalizedStringKey {
    switch choice {
    case .task: "For the rest of this task"
    case .always: "From now on, without asking"
    default: "Just this once"
    }
  }

  static func difference(_ difference: DraftDifference) -> LocalizedStringKey {
    switch difference {
    case .account: "The account is not the one you saw in the draft."
    case .recipients: "The recipients are not the ones you saw in the draft."
    case .copies: "The copies are not the ones you saw in the draft."
    case .subject: "The subject is not the one you saw in the draft."
    case .attachments: "The attachments are not the ones you saw in the draft."
    case .conversation: "The conversation is not the one you saw in the draft."
    case .other(let name): "“\(name)” is not what you saw in the draft."
    }
  }
}

/// A name with its value, marks included.
private struct SignedField: View {
  let name: Text
  let value: String

  init(name: LocalizedStringKey, value: String) {
    self.name = Text(name)
    self.value = value
  }

  init(field: ActionWords.Field) {
    name = Text(verbatim: field.name)
    value = field.value
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      name.font(Letters.caption).foregroundStyle(Tint.text2)
      Text(MarkedText.attributed(value)).exactly().fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct SheetWarning: View {
  let words: LocalizedStringKey

  init(_ words: LocalizedStringKey) { self.words = words }

  var body: some View {
    NoteLine(symbol: "exclamationmark.triangle.fill", text: Text(words), tint: Tint.danger)
  }
}

private struct Panel<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(Space.l)
      .ground(.card)
  }
}

private struct GrantPanel<More: View>: View {
  let grant: GrantBody
  let bot: String?
  let now: Date
  @ViewBuilder var more: More

  init(grant: GrantBody, bot: String?, now: Date, @ViewBuilder more: () -> More = { EmptyView() }) {
    self.grant = grant
    self.bot = bot
    self.now = now
    self.more = more()
  }

  var body: some View {
    Panel {
      ForEach(Array(GrantWords.lines(grant, bot: bot, now: now).enumerated()), id: \.offset) {
        index, line in
        Text(MarkedText.attributed(line)).exactly().font(
          index == 0 ? Letters.message.semibold : Letters.second)
      }
      more
    }
  }
}

/// Why the last try failed, or why the button is grey.
struct SigningNotes: View {
  let model: SigningModel
  let scrollToEnd: () -> Void

  var body: some View {
    Group {
      if let problem = model.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("signing.problem")
      }
      if let hint = model.hint {
        if model.wasReadToTheEnd {
          Text(hint).font(Letters.small).foregroundStyle(Tint.text2)
        } else {
          Button(action: scrollToEnd) {
            Label {
              Text(hint)
            } icon: {
              Image(systemName: "arrow.down")
            }
            .frame(minHeight: Size.touch).contentShape(.rect)
          }
          .font(Letters.small.semibold)
          .buttonStyle(.plain).foregroundStyle(SealTint.seal)
          .accessibilityIdentifier("signing.scroll")
        }
      }
    }
    .frame(maxWidth: .infinity)
  }
}

/// Approve and Deny. Approve is grey until the end of the content was on screen.
private struct SigningBar: View {
  let model: SigningModel
  let scrollToEnd: () -> Void

  var body: some View {
    VStack(spacing: Space.s) {
      SigningNotes(model: model, scrollToEnd: scrollToEnd)
      ButtonRow(spacing: Space.m) { buttons }
    }
    .padding(.horizontal, Space.l)
    .padding(.vertical, Space.m)
    .frame(maxWidth: Size.column)
    .frame(maxWidth: .infinity)
    .background(Tint.raised.ignoresSafeArea())
    .overlay(alignment: .top) { SealTint.seal.frame(height: Size.line) }
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }

  @ViewBuilder private var buttons: some View {
    deny
    if case .refused = model.content {
    } else {
      MainButton(.page, id: "signing.approve") {
        Task { await model.sign() }
      } words: {
        if model.isSigning {
          ProgressView()
        } else {
          Label(model.signTitle, systemImage: "faceid").lineLimit(1)
        }
      }
      .disabled(!model.canSign)
    }
  }

  @ViewBuilder private var deny: some View {
    if let approval = model.approval {
      Group {
        if approval.choices.contains(.never) {
          WordMenu(id: "signing.deny") {
            Button("Deny this time") { Task { await model.deny() } }
              .accessibilityIdentifier("signing.deny.once")
            Button("Never allow this", role: .destructive) { Task { await model.never() } }
              .accessibilityIdentifier("signing.never")
          } words: {
            Text("Deny")
          }
        } else {
          QuietButton("Deny", id: "signing.deny") { Task { await model.deny() } }
        }
      }
      .tint(Tint.danger)
      .disabled(model.isSigning)
    } else {
      QuietButton("Not now", id: "signing.not_now") { model.dismiss() }
    }
  }
}
