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
          Color.clear.frame(height: Size.line)
            .onScrollVisibilityChange(threshold: 0.5) { [reading = model.reading] in
              model.end(of: reading, isVisible: $0)
            }
            .id(model.end)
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
          withAnimation(Motion.settle) { scroll.scrollTo(model.end, anchor: .bottom) }
        }
      }
    }
    .background(Tint.sealPage.ignoresSafeArea())
    .tint(Tint.seal)
    .interactiveDismissDisabled()
    .task { await model.run() }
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
          now: workspace.now(), saysCovers: true)
      }
    case .owner(let body, let change): OwnerContent(body: body, change: change)
    case .mandate(let sheets):
      ForEach(sheets) { sheet in
        let bot = bots.first { $0.slug == sheet.sheet.bot }?.name ?? sheet.sheet.bot
        Text(MarkedText.attributed(MandateWords.title(sheet.offer, bot: bot, now: workspace.now())))
          .exactly().font(Letters.seal).accessibilityAddTraits(.isHeader)
        MandateContent(
          sheet: sheet, bot: bot, now: workspace.now(),
          isOn: { term, kind in
            Binding(get: { model.covers(term, kind) }, set: { model.set(term, kind, $0) })
          },
          setMost: { term, number in Task { await model.setMost(number, on: term) } })
      }
    }
  }

  private func heading(_ text: LocalizedStringKey) -> some View {
    Text(text).font(Letters.seal).accessibilityAddTraits(.isHeader)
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
    Text(OwnerWords.title(request)).font(Letters.seal)
      .accessibilityAddTraits(.isHeader)
    let fields = OwnerWords.fields(request)
    if !fields.isEmpty { Panel { ForEach(fields) { SignedField(field: $0) } } }
    if let change { DiffView(diff: change) }
    if case .proposal = request, change == nil {
      SheetWarning("The text of this suggestion is not the one that would be signed.")
    }
    ForEach(Array(OwnerWords.automations(request).enumerated()), id: \.offset) { _, item in
      Panel {
        Text(MarkedText.attributed(item.slug)).font(Letters.strong)
        Text(MarkedText.attributed("\(item.bot), version \(item.version)")).font(Letters.text)
        Text(verbatim: item.digest).font(Letters.digest).foregroundStyle(Tint.quiet)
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
    Text(ActionWords.title(content)).font(Letters.seal)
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
        ForEach(Array(files.enumerated()), id: \.offset) { _, file in
          FileRow(file: ShownFile(file), stage: stage)
        }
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
    if let sheet = approval.selection {
      let name = bot?.name ?? content.bot
      if model.choice == .always {
        Text(MarkedText.attributed(Self.place(sheet, name)))
          .exactly().font(Letters.strong).accessibilityAddTraits(.isHeader)
        MandateContent(
          sheet: sheet, bot: name, now: now(), shownAbove: approval.term?.grant.grantId)
      } else if !approval.choices.contains(.always) {
        VStack(alignment: .leading, spacing: Space.s) {
          Text(
            MarkedText.attributed(
              sheet.sheet.everyday
                ? "The list of what \(name) may do without asking is full."
                : "The sheet of this work is full.")
          )
          .exactly().font(Letters.note).foregroundStyle(Tint.quiet)
          QuietButton("Take something off", .line, id: "signing.mandates") {
            model.dismiss()
            Task { await stage.perform(.open(surface: MandatesSurface.id, [:]), card: nil) }
          }
        }
      }
    }
  }

  @ViewBuilder private var payload: some View {
    if let text = approval.payloadText {
      if !text.isEmpty {
        VStack(alignment: .leading, spacing: Space.s) {
          Text("Exactly this").font(Letters.label).foregroundStyle(Tint.quiet)
          if text.hasPrefix("--- ") || text.hasPrefix("@@") {
            DiffView(diff: text)
          } else {
            Text(MarkedText.attributed(text)).exactly().textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
              .accessibilityIdentifier("signing.payload")
          }
        }
        .padding(Space.l)
        .ground(.signed)
      }
    } else {
      SheetWarning("The content is not text and cannot be shown in full. It can only be denied.")
    }
  }

  private var earlier: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      SheetWarning("An earlier copy may have gone. Signing sends it anyway.")
      ForEach(approval.earlier, id: \.id) { copy in
        Text(Words.moment(Date(millis: copy.at), now: now())).font(Letters.note)
          .foregroundStyle(Tint.quiet)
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

  private var howLong: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("How long this counts").font(Letters.strong).accessibilityAddTraits(.isHeader)
      ForEach(model.standingChoices, id: \.self) { choice in
        ChoiceRow(
          Text(words(choice)), isChosen: model.choice == choice, on: .paper,
          id: "signing.choice.\(choice.rawValue)"
        ) { model.choice = choice }
      }
    }
  }

  private func grantPanel(_ grant: GrantBody) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("The permission you would sign too").font(Letters.strong).accessibilityAddTraits(
        .isHeader)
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
              Text("Your rules do not offer this here.").font(Letters.note).foregroundStyle(
                Tint.quiet)
            }
          }
        }
        if model.choice == .always, let term = approval.term {
          MostADay(term: term) { number in Task { await model.setMost(number, on: term) } }
        }
      }
    }
  }

  private func fact(_ name: LocalizedStringKey, _ value: String) -> some View {
    SignedField(name: name, value: value)
  }

  /// What the signed term counts for.
  private static func place(_ offer: VerifiedOffer, _ bot: String) -> String {
    switch (offer.offer.why, offer.sheet.everyday) {
    case (.number, true): "It changes the number on the list of what \(bot) may do without asking"
    case (.number, false): "It changes the number on the sheet of this work, and of no other"
    case (_, true): "It goes on the list of what \(bot) may do without asking"
    case (_, false): "It goes on the sheet of this work, and counts for no other"
    }
  }

  private func words(_ choice: ApprovalDecision) -> LocalizedStringKey {
    switch choice {
    case .task: "For the rest of this task"
    case .always where approval.selection?.offer.why == .number: "Change the number"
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
struct SignedField: View {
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
      name.font(Letters.label).foregroundStyle(Tint.quiet)
      Text(MarkedText.attributed(value)).exactly().fixedSize(horizontal: false, vertical: true)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct SheetWarning: View {
  let words: Text

  init(_ words: LocalizedStringKey) { self.words = Text(words) }
  /// Words with names in them that somebody else chose. Marks and letters that hide are shown.
  init(marked: String) { words = Text(MarkedText.attributed(marked)) }

  var body: some View {
    NoteLine(symbol: "exclamationmark.triangle.fill", text: words, tint: Tint.warn)
  }
}

struct Panel<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) { content }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(Space.l)
      .ground(.paper)
  }
}

struct GrantPanel<More: View>: View {
  let grant: GrantBody
  let bot: String?
  let now: Date
  /// False where switches below say what else it covers.
  let saysCovers: Bool
  @ViewBuilder var more: More

  init(
    grant: GrantBody, bot: String?, now: Date, saysCovers: Bool = false,
    @ViewBuilder more: () -> More = { EmptyView() }
  ) {
    self.grant = grant
    self.bot = bot
    self.now = now
    self.saysCovers = saysCovers
    self.more = more()
  }

  var body: some View {
    Panel {
      let lines = GrantWords.lines(grant, bot: bot, now: now, saysCovers: saysCovers)
      ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
        Text(MarkedText.attributed(line)).exactly().font(index == 0 ? Letters.strong : Letters.text)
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
        Text(problem).font(Letters.note).foregroundStyle(Tint.bad)
          .accessibilityIdentifier("signing.problem")
      }
      if let hint = model.hint {
        if model.wasReadToTheEnd {
          Text(hint).font(Letters.note).foregroundStyle(Tint.quiet)
        } else {
          Button(action: scrollToEnd) {
            Label {
              Text(hint)
            } icon: {
              Image(systemName: "arrow.down")
            }
            .frame(minHeight: Size.touch).contentShape(.rect)
          }
          .font(Letters.lineButton)
          .buttonStyle(.plain).foregroundStyle(Tint.seal)
          .accessibilityIdentifier("signing.scroll")
        }
      }
      if let note = model.note {
        NoteLine(symbol: "clock", text: Text(note)).accessibilityIdentifier("signing.note")
        MainButton(.page, id: "signing.done") {
          model.dismiss()
        } words: {
          Text("Done")
        }
      } else {
        ButtonRow(spacing: Space.m) { buttons }
      }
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
      MainButton(.page, id: "signing.approve") {
        Task { await model.sign() }
      } words: {
        if model.isSigning {
          ProgressView()
        } else {
          Label(title, systemImage: "faceid").lineLimit(1)
        }
      }
      .foregroundStyle(model.canSign ? Tint.onSeal : Tint.quiet)
      .disabled(!model.canSign)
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
      Group {
        if approval.choices.contains(.never) {
          QuietMenu(.page, id: "signing.deny") {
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
      .tint(Tint.bad)
      .disabled(model.isSigning)
    } else if model.change != nil {
      QuietButton("Drop", id: "signing.drop") { Task { await model.decline() } }
        .disabled(model.isSigning)
    } else {
      QuietButton("Not now", id: "signing.not_now") { model.dismiss() }
    }
  }
}
