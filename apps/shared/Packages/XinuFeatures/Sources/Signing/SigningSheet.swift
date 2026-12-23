import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync
import XinuVerify

/// The only place where the owner signs. It takes no Markdown and no text of a bot as its own words.
struct SigningSheet: View {
  @State private var model: SigningModel
  private let stage: Stage
  private let workspace: Workspace
  private let bots: [BotFace]
  private static let end = "end"

  init(
    _ item: SigningItem, stage: Stage, workspace: Workspace, bots: [BotFace],
    close: @escaping () -> Void
  ) {
    _model = State(initialValue: SigningModel(item, workspace: workspace, close: close))
    self.stage = stage
    self.workspace = workspace
    self.bots = bots
  }

  var body: some View {
    ScrollViewReader { scroll in
      ScrollView {
        VStack(alignment: .leading, spacing: Space.xl) {
          content
          Color.clear.frame(height: Size.line).id(Self.end)
            .onScrollVisibilityChange(threshold: 0.5) { model.end(isVisible: $0) }
            .accessibilityHidden(true)
        }
        .padding(.horizontal, Space.l)
        .padding(.top, Space.xl)
        .frame(maxWidth: Size.reading, alignment: .leading)
        .frame(maxWidth: .infinity)
      }
      .accessibilityIdentifier("signing.sheet")
      .safeAreaInset(edge: .top, spacing: 0) {
        SealBand(title: "Your signature") { model.dismiss() }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        SigningBar(model: model) {
          withAnimation(Motion.settle) { scroll.scrollTo(Self.end, anchor: .bottom) }
        }
      }
    }
    .background(Tint.sealPage.ignoresSafeArea())
    .tint(Tint.seal)
    .interactiveDismissDisabled()
    .task { await model.load() }
  }

  @ViewBuilder private var content: some View {
    switch model.content {
    case .loading:
      ProgressView("Checking what will be sent").frame(maxWidth: .infinity).padding(Space.xxl)
    case .refused(let why):
      heading("This cannot be signed")
      Text(why)
    case .decision(let approval, let differences):
      DecisionContent(
        model: model, approval: approval, differences: differences, stage: stage,
        bot: bots.first { $0.slug == approval.content.bot }, now: workspace.now)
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
    Text(text).font(.system(.title, design: .serif).bold()).accessibilityAddTraits(.isHeader)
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
    Text(OwnerWords.title(request)).font(.system(.title, design: .serif).bold())
      .accessibilityAddTraits(.isHeader)
    let fields = OwnerWords.fields(request)
    if !fields.isEmpty { Panel { ForEach(fields) { SignedField(field: $0) } } }
    if let change { DiffView(diff: change) }
    if case .proposal = request, change == nil {
      SheetWarning("The text of this suggestion is not the one that would be signed.")
    }
    ForEach(Array(OwnerWords.automations(request).enumerated()), id: \.offset) { _, item in
      Panel {
        Text(MarkedText.attributed(item.slug)).font(.headline)
        Text(MarkedText.attributed("\(item.bot), version \(item.version)")).font(.subheadline)
        Text(verbatim: item.digest).font(.caption.monospaced()).foregroundStyle(Tint.quiet)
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
  let bot: BotFace?
  let now: @Sendable () -> Date

  var body: some View {
    let content = approval.content
    Text(ActionWords.title(content)).font(.system(.title, design: .serif).bold())
      .accessibilityAddTraits(.isHeader)
    ForEach(Array(differences.enumerated()), id: \.offset) { _, difference in
      SheetWarning(Self.words(difference))
    }
    if !approval.earlier.isEmpty { earlier }
    Panel {
      ForEach(ActionWords.fields(content.target)) { SignedField(field: $0) }
      ForEach(ActionWords.hosts(content.target).filter { !Domain.warnings($0).isEmpty }, id: \.self)
      {
        host in
        ForEach(Array(Domain.warnings(host).enumerated()), id: \.offset) { _, warning in
          SheetWarning(LinkSheet.words(warning))
        }
      }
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
        ForEach(files, id: \.sha256) { FileRow(file: ShownFile($0), stage: stage) }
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
    if let grant = model.grant { grantPanel(grant) }
  }

  @ViewBuilder private var payload: some View {
    if let text = approval.payloadText {
      if !text.isEmpty {
        VStack(alignment: .leading, spacing: Space.s) {
          Text("Exactly this").font(.caption).foregroundStyle(Tint.quiet)
          if text.hasPrefix("--- ") || text.hasPrefix("@@") {
            DiffView(diff: text)
          } else {
            Text(MarkedText.attributed(text)).exactly().textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
              .accessibilityIdentifier("signing.payload")
          }
        }
        .padding(Space.l)
        .background(Tint.sealPaper, in: .rect(cornerRadius: Corner.small))
        .overlay {
          RoundedRectangle(cornerRadius: Corner.small).strokeBorder(
            Tint.seal, lineWidth: Space.hair)
        }
      }
    } else {
      SheetWarning("The content is not text and cannot be shown in full. It can only be denied.")
    }
  }

  private var earlier: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      SheetWarning("An earlier copy may have gone. Signing sends it anyway.")
      ForEach(approval.earlier, id: \.id) { copy in
        Text(Words.moment(Date(millis: copy.at), now: now())).font(.footnote)
          .foregroundStyle(Tint.quiet)
      }
      if let card = model.item.card {
        Button("Check again") {
          model.dismiss()
          Task {
            await stage.perform(.answer(CardAnswerBody(action: "check_again")), card: card)
          }
        }
        .buttonStyle(.bordered).buttonBorderShape(.capsule)
        .accessibilityIdentifier("signing.check_again")
      }
    }
  }

  private var howLong: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("How long this counts").font(.headline).accessibilityAddTraits(.isHeader)
      ForEach(model.standingChoices, id: \.self) { choice in
        Button {
          model.choice = choice
        } label: {
          HStack(spacing: Space.m) {
            Image(systemName: model.choice == choice ? "largecircle.fill.circle" : "circle")
              .foregroundStyle(Tint.seal).accessibilityHidden(true)
            Text(Self.words(choice)).multilineTextAlignment(.leading)
            Spacer(minLength: 0)
          }
          .padding(.horizontal, Space.l)
          .frame(minHeight: Size.touch + Space.s)
          .background(Tint.sealPaper, in: .rect(cornerRadius: Corner.small))
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(model.choice == choice ? .isSelected : [])
        .accessibilityIdentifier("signing.choice.\(choice.rawValue)")
      }
    }
  }

  private func grantPanel(_ grant: GrantBody) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("The permission you would sign too").font(.headline).accessibilityAddTraits(.isHeader)
      GrantPanel(grant: grant, bot: bot?.name, now: now()) {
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
              Text("Your rules do not offer this here.").font(.footnote).foregroundStyle(Tint.quiet)
            }
          }
        }
      }
    }
  }

  private func fact(_ name: LocalizedStringKey, _ value: String) -> some View {
    SignedField(name: name, value: value)
  }

  private static func words(_ choice: ApprovalDecision) -> LocalizedStringKey {
    switch choice {
    case .task: "For the rest of this task"
    case .always: "From now on, without asking"
    default: "Just this once"
    }
  }

  private static func words(_ difference: DraftDifference) -> LocalizedStringKey {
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
      name.font(.caption).foregroundStyle(Tint.quiet)
      Text(MarkedText.attributed(value)).exactly().fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

private struct SheetWarning: View {
  let words: LocalizedStringKey

  init(_ words: LocalizedStringKey) { self.words = words }

  var body: some View {
    NoteLine(symbol: "exclamationmark.triangle.fill", text: Text(words), tint: Tint.warn)
  }
}

private struct Panel<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(Space.l)
      .background(Tint.sealPaper, in: .rect(cornerRadius: Corner.small))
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
        Text(MarkedText.attributed(line)).exactly().font(index == 0 ? .headline : .subheadline)
      }
      more
    }
  }
}

/// Approve and Deny. Approve is grey until the end of the content was on screen.
private struct SigningBar: View {
  let model: SigningModel
  let scrollToEnd: () -> Void

  var body: some View {
    VStack(spacing: Space.s) {
      if let problem = model.problem {
        Text(problem).font(.footnote).foregroundStyle(Tint.bad)
          .accessibilityIdentifier("signing.problem")
      }
      if let hint = model.hint {
        if model.wasReadToTheEnd {
          Text(hint).font(.footnote).foregroundStyle(Tint.quiet)
        } else {
          Button(action: scrollToEnd) {
            Label {
              Text(hint)
            } icon: {
              Image(systemName: "arrow.down")
            }
            .frame(minHeight: Size.touch).contentShape(.rect)
          }
          .font(.footnote.weight(.medium))
          .buttonStyle(.plain).foregroundStyle(Tint.seal)
          .accessibilityIdentifier("signing.scroll")
        }
      }
      ButtonRow(spacing: Space.m) { buttons }
    }
    .padding(.horizontal, Space.l)
    .padding(.vertical, Space.m)
    .frame(maxWidth: Size.reading)
    .frame(maxWidth: .infinity)
    .background(Tint.sealPage.ignoresSafeArea())
    .overlay(alignment: .top) { Tint.seal.frame(height: Size.line) }
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }

  @ViewBuilder private var buttons: some View {
    deny
    if case .refused = model.content {
    } else {
      Button {
        Task { await model.sign() }
      } label: {
        Group {
          if model.isSigning {
            ProgressView()
          } else {
            Label(title, systemImage: "faceid").lineLimit(1)
          }
        }
        .frame(maxWidth: .infinity, minHeight: Space.xl + Space.s)
      }
      .buttonStyle(.borderedProminent).buttonBorderShape(.capsule)
      .font(.body.weight(.semibold))
      .foregroundStyle(model.canSign ? Tint.onSeal : Color.secondary)
      .disabled(!model.canSign)
      .accessibilityIdentifier("signing.approve")
    }
  }

  private var title: LocalizedStringKey {
    if let approval = model.approval {
      return approval.earlier.isEmpty ? "Approve" : "Send anyway"
    }
    return "Sign"
  }

  @ViewBuilder private var deny: some View {
    if let approval = model.approval {
      let label = Text("Deny").frame(maxWidth: .infinity, minHeight: Space.xl + Space.s)
      Group {
        if approval.choices.contains(.never) {
          Menu {
            Button("Deny this time") { Task { await model.deny() } }
              .accessibilityIdentifier("signing.deny.once")
            Button("Never allow this", role: .destructive) { Task { await model.never() } }
              .accessibilityIdentifier("signing.never")
          } label: {
            label
          }
        } else {
          Button {
            Task { await model.deny() }
          } label: {
            label
          }
        }
      }
      .buttonStyle(.bordered).buttonBorderShape(.capsule)
      .font(.body.weight(.semibold)).tint(Tint.bad)
      .disabled(model.isSigning)
      .accessibilityIdentifier("signing.deny")
    } else {
      Button {
        model.dismiss()
      } label: {
        Text("Not now").frame(maxWidth: .infinity, minHeight: Space.xl + Space.s)
      }
      .buttonStyle(.bordered).buttonBorderShape(.capsule).font(.body.weight(.semibold))
    }
  }
}
