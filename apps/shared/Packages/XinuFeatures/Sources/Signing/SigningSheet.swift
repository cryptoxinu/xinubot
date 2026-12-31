import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

/// The only place where the owner signs. It takes no Markdown and no text of a bot as its own words. "Always" is a
/// second page of the same sheet.
struct SigningSheet: View {
  @State private var model: SigningModel
  private let stage: Stage
  private let workspace: Workspace
  private let bots: [BotFace]
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  #if DEBUG
    @Environment(\.opensAtStart) private var opensAtStart
  #endif

  init(
    _ item: SigningItem, stage: Stage, workspace: Workspace, bots: [BotFace],
    close: @escaping () -> Void
  ) {
    _model = State(
      initialValue: SigningModel(
        item, workspace: workspace, close: close,
        readRestore: { PutBackSurface.open(stage) }))
    self.stage = stage
    self.workspace = workspace
    self.bots = bots
  }

  var body: some View {
    page
      .id(model.choice)
      .transition(
        reduceMotion ? .opacity : .push(from: model.choice == .once ? .leading : .trailing)
      )
      .tint(Tint.ink)
      .interactiveDismissDisabled(model.isSigning)
      .task { await model.run() }
      .task(id: workspace.link.isLive) { await model.linkChanged() }
      .task(id: model.around) { await model.lookAgain() }
      .task(id: model.answered != nil) { await model.watchAnswer() }
      #if DEBUG
        .onChange(of: model.approval != nil, initial: true) { _, isThere in
          guard isThere, opensAtStart?.hasSuffix(".always") == true else { return }
          if model.choice == .once { turn(to: .always) }
        }
      #endif
  }

  @ViewBuilder private var page: some View {
    if model.isStopped {
      let warning = LookAlikeSheet(model.strange) {
        Task { await model.putAway() }
      } insist: {
        model.insist()
      }
      if Compat.isPhone { warning } else { MacStopped(warning) { model.dismiss() } }
    } else if Compat.isPhone {
      phone
    } else {
      mac
    }
  }

  private var phone: some View {
    let reading = model.reading
    let onEnd = { model.end(of: reading, isVisible: $0) }
    return FittedSheet(id: "signing.sheet", end: model.end, onEnd: onEnd) {
      SealLine(words: "Xinu Bot", until: model.approval?.expiresAt, now: workspace.now)
      SigningPage(model: model, stage: stage, workspace: workspace, bots: bots)
    } foot: { toEnd in
      SigningFoot(model: model, isLive: workspace.link.isLive, turn: turn, toEnd: toEnd)
    }
  }

  private var mac: some View {
    MacSigning(
      model: model, isLive: workspace.link.isLive, now: workspace.now,
      changeRule: model.changeRule(on: stage), turn: turn
    ) {
      SigningPage(model: model, stage: stage, workspace: workspace, bots: bots)
    }
  }

  /// Each page has to be read to its own end.
  private func turn(to choice: ApprovalDecision) {
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      model.choice = choice
    }
  }

}

/// What the sheet says over its buttons. Everything on it is read before it can be signed.
struct SigningPage: View {
  let model: SigningModel
  let stage: Stage
  let workspace: Workspace
  let bots: [BotFace]

  var body: some View {
    switch model.content {
    case .textOrder(let card, let terms):
      SheetQuestion(question: card.renewal == true ? "Renew these texts?" : "Allow these texts?")
      StrangeWarnings(strange: model.strange)
      TextOrderDetails(terms: terms)
      Text(
        workspace.lock?.known == nil
          ? "You can take this order back in Without asking."
          : "You can take this order back in Lock."
      )
      .font(Letters.second).foregroundStyle(Tint.text2)
      TechnicalDetails(id: "signing.exact") { ExactText(text: terms.canonical) }
    case .loading:
      SheetQuestion(question: "One moment")
      Text("Checking what will be sent").font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.top, Space.xs)
    case .refused(let why):
      SheetQuestion(question: "This cannot be signed")
      Text(why).exactly().font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
    case .keys(let keys): HookKeyPage(keys: keys)
    case .decision(let approval, let differences):
      let bot = bots.first { $0.slug == approval.content.bot }
      if let grant = model.grant {
        GrantPage(model: model, approval: approval, grant: grant, bot: bot, now: workspace.now())
      } else {
        ActPage(
          model: model, approval: approval, differences: differences, stage: stage, bot: bot,
          bots: bots,
          now: workspace.now)
      }
      if model.handsOver, let handOver = model.handOver {
        ApproveOn(model: handOver, isLive: workspace.link.isLive)
      }
    case .renewal(let grants, let leftOut):
      RenewalPage(
        model: model, grants: grants, leftOut: leftOut, bots: bots, now: workspace.now())
    case .limits(let limits): LimitsToSign(limits: limits, before: model.before)
    case .owner(let body, let change, let words, let connector):
      StrangeWarnings(strange: model.strange)
      if let bot = model.newBot, let change {
        NewBotToSign(bot: bot, change: change, picture: model.botPicture)
      } else {
        OwnerPage(
          request: body, change: change, words: words, connector: connector, account: model.account,
          warning: OwnerWords.warning(body, now: workspace.now()), before: model.before,
          place: model.codes?.sourceName)
      }
      ForEach(Array(OwnerWords.automations(body).enumerated()), id: \.offset) { _, item in
        AutomationTick(model: model, item: item, isOffered: OwnerWords.offersTicks(body))
      }
    case .mandate(let sheets, let leftOut):
      MandatePage(
        model: model, sheets: sheets, leftOut: leftOut, bots: bots, now: workspace.now())
    case .errand(let errand):
      StrangeWarnings(strange: model.strange)
      ErrandPage(errand: errand, bots: bots, now: workspace.now())
    case .call(let call):
      StrangeWarnings(strange: model.strange)
      CallPage(call: call, now: workspace.now())
    }
  }
}

/// An automation whose exact version is signed with a change. Of a bot that changes, the owner can leave one out.
private struct AutomationTick: View {
  let model: SigningModel
  let item: AutomationRef
  let isOffered: Bool

  var body: some View {
    let id = SigningModel.id(item)
    VStack(alignment: .leading, spacing: Space.hair) {
      if isOffered {
        Toggle(isOn: Binding(get: { model.takes(id) }, set: { model.take(id, $0) })) { name }
          .accessibilityIdentifier("signing.automation.\(item.slug)")
        if !model.takes(id) {
          Text("It will not run until you approve it.").font(Letters.second)
            .accessibilityIdentifier("signing.automation.\(item.slug).waits")
        }
      } else {
        name
      }
      TechnicalDetails(id: "signing.automation.\(item.slug).exact") {
        Text("The number of exactly this version:").font(Letters.small).foregroundStyle(Tint.text2)
        Text(verbatim: item.digest).exactly().font(Letters.codeSmall).foregroundStyle(Tint.text2)
      }
    }
    .padding(.top, Space.card)
    .accessibilityElement(children: .contain)
  }

  private var name: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(MarkedText.attributed(item.slug)).exactly().font(Letters.message.medium)
      Text(MarkedText.attributed("\(item.bot), version \(item.version)")).exactly()
        .font(Letters.second)
    }
  }
}

extension SigningModel {
  /// Opens the rule that asked, where the act names one. It answers nothing: the card stays as it is, and the page behind
  /// it shows what can be chosen.
  func changeRule(on stage: Stage) -> (() -> Void)? {
    guard grant == nil, let approval,
      let rule = RuleWords.ask(approval.rule, approval.content)
    else { return nil }
    return {
      self.dismiss()
      stage.rule = rule
    }
  }
}

struct MacConfirmationPicture: View {
  let encoded: String
  @State private var picture: Image?

  var body: some View {
    Group {
      if let picture {
        picture.resizable().scaledToFit().accessibilityLabel("Window on the bot’s Mac")
      } else {
        Text("The window picture is unavailable.")
      }
    }
    .task(id: encoded) {
      picture = nil
      guard encoded.utf8.count <= 400_000, let data = Data(base64Encoded: encoded) else { return }
      let decoded = await Compat.talkPicture(data, longest: 1024)
      if !Task.isCancelled { picture = decoded?.image }
    }
  }
}

/// What will happen, to whom, with which words, and why it is asked: in this order.
private struct ActPage: View {
  let model: SigningModel
  let approval: VerifiedApproval
  let differences: [DraftDifference]
  let stage: Stage
  let bot: BotFace?
  let bots: [BotFace]
  let now: @Sendable () -> Date

  var body: some View {
    let content = approval.content
    let place = ActionWords.place(content.target)
    let people = ActionWords.people(content.target, in: place?.key)
    SheetQuestion(
      question: ActionWords.question(approval),
      place: FirstOfMany.isLong(people) ? nil : place?.words)
    if FirstOfMany.isLong(people) { FirstOfMany(people, id: "signing.people") }
    if let oneYes = ActionWords.oneYes(content.target) {
      Text(verbatim: oneYes).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, Space.xs)
        .accessibilityIdentifier("signing.oneYes")
    }
    if content.tool == "computer", case .string(let picture)? = content.target["screenPicture"] {
      MacConfirmationPicture(encoded: picture)
    }
    ForEach(Array(differences.enumerated()), id: \.offset) { _, difference in
      SheetWarning(Self.words(difference))
    }
    if content.tool == "draft_message" { draftWarnings }
    if !approval.earlier.isEmpty { earlier }
    StrangeWarnings(strange: model.strange)
    Facts {
      if let use = approval.vault { SignedFact(VaultWords.kind(use.kind), UseWords.item(use)) }
      if approval.series == nil, let text = ShortText.of(approval.payloadText) {
        SignedFact(content.tool == "sign_in" && approval.vault == nil ? "Login" : "What", text)
          .accessibilityIdentifier("signing.payload")
      }
      if let account = ActionWords.account(content.target) {
        // The name is for reading. What is signed is the account behind it.
        let handle = content.tool == "draft_message" ? model.draft?.x?.handle : nil
        SignedFact(
          content.tool == "draft_message" ? "From" : "Account",
          handle.map { "\($0)\n\(account)" } ?? account)
      }
      ForEach(
        ActionWords.fields(content).filter {
          $0.id != place?.key && !(content.tool == "computer" && $0.id == "screenPicture")
        }
      ) { field in
        let copies = ActionWords.people(content.target, in: field.id)
        if FirstOfMany.isLong(copies) {
          FactRow(Text(verbatim: field.name)) {
            FirstOfMany(copies, id: "signing.people.\(field.id)")
          }
          .accessibilityElement(children: .contain)
        } else {
          SignedFact(field)
        }
      }
      SignedFact(
        "Asked by",
        "\(bot?.name ?? content.bot), in \(Words.space(content.space)), on \(ActionWords.machine(content.machine))",
        bot: bot)
      if !approval.rule.isEmpty { SignedFact("Your rule", RuleWords.plain(approval.rule)) }
      if let source = approval.taintSource { SignedFact("It had read", source) }
      if let disclosure = approval.disclosure { SignedFact("Would leave", disclosure) }
    }
    .padding(.top, Space.l)
    if approval.vault != nil { UseSheetPart(model: model, approval: approval, bots: bots) }
    // On the Mac it stands in the foot, where it takes no room from the facts.
    if Compat.isPhone, let changeRule = model.changeRule(on: stage) {
      QuietAction(to: Text("Change this rule"), id: "signing.rule", action: changeRule)
        .frame(minHeight: Size.touch)
    }
    payload
    let files = ActionWords.attachments(content.target)
    ForEach(Array(files.enumerated()), id: \.offset) { _, file in
      FileRow(file: ShownFile(file), stage: stage).padding(.top, Space.m)
    }
    if let sheet = approval.selection, !approval.choices.contains(.always) { full(sheet) }
  }

  /// Why "Always" is not offered, and what helps.
  private func full(_ sheet: VerifiedOffer) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(
        MarkedText.attributed(
          sheet.sheet.everyday
            ? "The list of what \(bot?.name ?? approval.content.bot) may do without asking is full."
            : "The sheet of this work is full.")
      )
      .exactly().font(Letters.small).foregroundStyle(Tint.text2)
      QuietAction(to: Text("Take something off"), id: "signing.mandates") {
        model.dismiss()
        Task { await stage.perform(.open(surface: MandatesSurface.id, [:]), card: nil) }
      }
      .frame(minHeight: Size.touch)
    }
    .padding(.top, Space.l)
  }

  /// Every post by itself, for each of them is signed and goes by itself, in this order.
  private func posts(_ series: VerifiedSeries) -> some View {
    ForEach(Array(series.parts.enumerated()), id: \.offset) { at, part in
      let title = Text("Post \(at + 1) of \(series.parts.count)")
      VStack(alignment: .leading, spacing: Space.xs) {
        title.font(Letters.small.medium).foregroundStyle(Tint.text2)
        Text(MarkedText.attributed(part.text)).font(Letters.message).exactly()
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, Space.l).padding(.vertical, Space.card)
          .ground(.bubble)
      }
      .padding(.top, Space.m)
      .accessibilityElement(children: .combine)
      .accessibilityLabel(Text("\(title). \(MarkedText.legible(part.text))"))
      .accessibilityIdentifier("signing.post.\(at)")
    }
  }

  @ViewBuilder private var payload: some View {
    if let series = approval.series {
      posts(series)
    } else if let text = approval.payloadText {
      if !text.isEmpty, ShortText.of(text) == nil {
        Group {
          if approval.content.tool != "draft_message",
            text.hasPrefix("--- ") || text.hasPrefix("@@")
          {
            DiffView(diff: text)
          } else {
            Text(MarkedText.attributed(text)).font(Letters.message).exactly()
              .textSelection(.enabled)
              .frame(maxWidth: .infinity, alignment: .leading)
              .padding(.horizontal, Space.l).padding(.vertical, Space.card)
              .ground(.bubble)
              .accessibilityIdentifier("signing.payload")
          }
        }
        .padding(.top, Space.tight)
      }
    } else {
      SheetWarning("The content is not text and cannot be shown in full. It cannot be signed.")
    }
  }

  @ViewBuilder private var draftWarnings: some View {
    if let price = model.draft?.x?.priceMicro {
      NoteLine(symbol: "dollarsign.circle", text: Text("Posting it costs \(Money.words(price))"))
    }
    if let warning = approval.mayHaveGone ?? model.draft?.mayHaveGone {
      SheetWarning(marked: warning)
    }
    let facts = approval.draftFacts
    ForEach(Array(facts.filter { DraftFacts.isWarning($0.kind) }.enumerated()), id: \.offset) {
      _, fact in
      SheetWarning(marked: DraftFacts.words(fact))
    }
    let others = DraftFacts.others(approval.warnings, beside: facts)
    ForEach(Array(others.enumerated()), id: \.offset) { _, warning in
      SheetWarning(marked: warning)
    }
    let plain = facts.filter { !DraftFacts.isWarning($0.kind) }
    if !plain.isEmpty { DraftFacts(facts: plain).padding(.top, Space.m) }
    ForEach(Array(approval.draftNotes.enumerated()), id: \.offset) { _, note in
      if !note.text.isEmpty { SheetWarning(marked: note.text) }
    }
    ForEach(Array(approval.draftFlags.enumerated()), id: \.offset) { _, flag in
      if !approval.draftNotes.contains(where: { $0.flag == flag && !$0.text.isEmpty }) {
        SheetWarning(DraftNotes.words(flag))
      }
    }
    if let why = model.draft?.noGrant {
      Text(DraftNotes.words(why)).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true).padding(.top, Space.m)
    }
  }

  @ViewBuilder private var earlier: some View {
    SheetWarning(EarlierWords.warning)
    HStack(alignment: .firstTextBaseline, spacing: Space.l) {
      Text(
        MarkedText.attributed(
          approval.earlier.map { EarlierWords.line($0, now: now()) }.joined(separator: "\n"))
      )
      .exactly().font(Letters.small).foregroundStyle(Tint.text2)
      Spacer(minLength: 0)
      if let card = model.item.card {
        WordButton("Check again", .ink, id: "signing.check_again") {
          model.dismiss()
          Task {
            await stage.perform(.answer(CardAnswerBody(action: "check_again")), card: card)
          }
        }
      }
    }
    .padding(.top, Space.m)
  }

  private static func words(_ difference: DraftDifference) -> LocalizedStringResource {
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

/// What the owner reads of the copies that may have gone before this one.
enum EarlierWords {
  /// A yes lets it go as far as these copies are concerned. Whether it goes is asked once more after it: an account that
  /// was switched off or signed in anew since still stops it.
  static let warning: LocalizedStringResource =
    "An earlier copy may have gone. If you sign, this one may go as well."

  /// When it was, and to whom, for the same words can have gone to somebody else. One name can stand for many, as a yes
  /// names no more than a hundred.
  static func line(_ copy: EarlierCopy, now: Date) -> String {
    let at = Words.moment(Date(millis: copy.at), now: now)
    if let count = copy.count { return String(localized: "\(count) more up to \(at)") }
    guard let to = copy.to, !to.isEmpty else { return at }
    return String(localized: "\(at), to \(to)")
  }
}

/// A few words fit beside their name. Anything longer gets a block of its own.
enum ShortText {
  static func of(_ text: String?) -> String? {
    guard let text, !text.isEmpty, text.count <= 120, !text.contains("\n\n"),
      text.split(separator: "\n", omittingEmptySubsequences: false).count <= 3
    else { return nil }
    return text
  }
}

/// The act once more, and then exactly what would be allowed from now on. One Face ID signs both.
private struct GrantPage: View {
  let model: SigningModel
  let approval: VerifiedApproval
  let grant: GrantBody
  let bot: BotFace?
  let now: Date

  var body: some View {
    let act = ActionWords.title(approval.content)
    SheetQuestion(question: question)
    Facts {
      SignedFact(
        "Now",
        [act, ActionWords.place(approval.content.target)?.words]
          .compactMap(\.self).joined(separator: ", ")
          + (ActionWords.excerpt(approval.payloadText).map { "\n" + $0 } ?? ""))
      ForEach(
        GrantWords.fields(
          grant, target: approval.content.target, bot: bot?.name, now: now,
          saysCovers: !model.changesLimits)
      ) { field in
        if field.id == GrantWords.often, let term, sheet?.takesNumber(on: term) == true {
          MostADay(term: term, model: model)
        } else {
          SignedFact(field.name, field.value, bot: field.id == "Who" ? bot : nil)
        }
      }
      if model.changesLimits { ForEach(CoverSwitch.all, id: \.self) { covers($0) } }
    }
    .padding(.top, Space.l)
    // The usual permission keeps both limits. To widen it is a step of its own.
    if !model.changesLimits, CoverSwitch.all.contains(where: model.isOffered) {
      QuietAction(to: Text("Change the limits"), id: "signing.limits") { model.changeLimits() }
        .frame(minHeight: Size.touch)
    }
    if let sheet {
      SheetHeading(MandateWords.place(sheet, bot: name))
      MandateContent(
        sheet: sheet, bot: name, now: now,
        shownAbove: Set([term?.grant.grantId].compactMap(\.self)))
    }
  }

  private var name: String { bot?.name ?? approval.content.bot }
  /// What "Always" adds to, and the term that it adds.
  private var sheet: VerifiedOffer? { model.choice == .always ? approval.selection : nil }
  private var term: MandateTerm? { model.choice == .always ? approval.term : nil }

  private var question: String {
    if model.choice == .task { return "Allow this for the rest of the task?" }
    if let sheet, sheet.offer.why == .number {
      return MandateWords.title(sheet.offer, bot: name, now: now) + "?"
    }
    return GrantWords.question(approval.content, grant)
  }

  private func covers(_ kind: GrantSwitch) -> some View {
    CoverSwitch(
      kind: kind, isOffered: model.isOffered(kind), id: "signing.covers.\(kind.rawValue)",
      isOn: Binding(get: { model.covering.contains(kind) }, set: { model.set(kind, $0) }))
  }
}

/// One thing that a permission leaves out, and that the owner may let in.
struct CoverSwitch: View {
  static let all: [GrantSwitch] = [.tainted, .disclosure]

  let kind: GrantSwitch
  let isOffered: Bool
  let id: String
  let isOn: Binding<Bool>

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      CheckLine(Text(verbatim: GrantWords.sentence(kind)), isOn: isOn).disabled(!isOffered)
        .accessibilityIdentifier(id)
      if !isOffered {
        Text("Your rules do not offer this here.").font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
    .font(Letters.second).padding(.vertical, Space.ten)
  }
}

/// What the owner was stopped for stays on the sheet that they went on to.
private struct StrangeWarnings: View {
  let strange: [StrangeAddress]

  var body: some View {
    ForEach(strange) { SheetWarning("\($0.legible): \($0.why)") }
  }
}

private struct RenewalPage: View {
  let model: SigningModel
  let grants: [GrantRenewal]
  let leftOut: Int
  let bots: [BotFace]
  let now: Date

  var body: some View {
    SheetQuestion(
      question: grants.count == 1
        ? "Renew a permission?" : "Renew \(grants.count) permissions?")
    Text(
      "One signature renews those that are on. Anything else ends on its date, and then your bots ask."
    )
    .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
    if leftOut > 0 {
      SheetWarning(
        leftOut == 1
          ? "1 permission is left out, because its address has letters that can pass for others."
          : "\(leftOut) permissions are left out, because their addresses have letters that can pass for others."
      )
    }
    ForEach(Array(grants.enumerated()), id: \.offset) { index, grant in
      let bot = bots.first { $0.slug == grant.body.bot }
      if index > 0 { Hairline().padding(.vertical, Space.m) }
      Facts {
        ForEach(GrantWords.fields(grant.body, bot: bot?.name, now: now, saysCovers: true)) {
          SignedFact($0.name, $0.value, bot: $0.id == "Who" ? bot : nil)
        }
      }
      .padding(.top, Space.s)
      if grants.count > 1 {
        let id = grant.body.grantId
        Toggle(
          "Renew it", isOn: Binding(get: { model.takes(id) }, set: { model.take(id, $0) })
        )
        .font(Letters.message.medium).padding(.top, Space.s)
        .accessibilityLabel(Text(verbatim: GrantWords.renewalLabel(grant.body, bot: bot?.name)))
        .accessibilityIdentifier("signing.renew.\(id)")
      }
    }
  }
}

/// Several amounts at once. Each is a request of its own, and one Face ID signs all of them.
private struct LimitsToSign: View {
  let limits: [OwnerLimit]
  let before: [String: Int]

  var body: some View {
    SheetQuestion(question: "Allow these amounts?")
    Text("Your bots stop when one of them is reached.")
      .font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.xs)
    Facts {
      ForEach(limits, id: \.limit) { limit in
        SignedFact(
          SpendingLimit(key: limit.limit).title(Words.space),
          SpendingWords.changed(from: before[limit.limit], to: limit.ceilingMicro))
      }
    }
    .padding(.top, Space.l)
  }
}

struct OwnerPage: View {
  let request: OwnerBody
  let change: String?
  var words: [String] = []
  var connector: ChangeText?
  /// Whose things a deletion is about.
  var account: String?
  /// What it costs.
  let warning: String?
  /// How much each limit allows until now.
  var before: [String: Int] = [:]
  /// Where codes are read.
  var place: String?
  /// For a picture of what stands behind the folds.
  var opensFolds = false

  var body: some View {
    let access = change.flatMap(fullAccess)
    if let connector {
      ConnectorPage(text: connector)
    } else {
      SheetQuestion(
        question: OwnerWords.title(request, change, of: account) + "?", place: access?.place)
    }
    if words.isEmpty {
      let fields = OwnerWords.fields(request)
      if before[limit ?? ""] != nil || place != nil || !fields.isEmpty {
        Facts {
          if let limit, let now = before[limit] { SignedFact("Until now", Money.words(now)) }
          if let place { SignedFact("Read in", place) }
          ForEach(fields) { SignedFact($0) }
        }
        .padding(.top, Space.s)
      }
    } else {
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(words.enumerated()), id: \.offset) { _, line in
          Text(address: MarkedText.attributed(line)).font(Letters.message)
            .foregroundStyle(Tint.ink)
        }
      }
      .padding(.top, Space.s)
    }
    if let warning { SheetWarning("\(warning)") }
    if connector == nil, let change {
      if let access {
        FullAccessPage(words: access, change: change, opensFolds: opensFolds)
      } else {
        signed(change)
      }
    }
    let technical = OwnerWords.technical(request)
    if !technical.isEmpty {
      TechnicalDetails(id: "signing.exact", isOpen: opensFolds) {
        Facts { ForEach(technical) { SignedFact($0) } }
      }
    }
    if case .proposal = request, change == nil {
      SheetWarning("The text of this suggestion is not the one that would be signed.")
    }
  }

  /// The words above it are the daemon's and are not signed. This is, so each of its sentences stands open. A text without
  /// sentences stands open letter by letter, for nothing else that is signed says what it does.
  @ViewBuilder private func signed(_ change: String) -> some View {
    let saysItself = isRule && ChangeWords.saysItself(change)
    if saysItself { ChangeSentences(text: change).padding(.top, Space.m) }
    if ChangeWords.loosens(change) {
      Label("This lets your bots do more than before", systemImage: "lock.open")
        .font(Letters.second.medium).foregroundStyle(Tint.ink)
        .padding(.top, Space.m).accessibilityIdentifier("signing.loosens")
    }
    if isRule, let back = RuleChange(change).takeBack {
      Text(address: MarkedText.attributed(back)).font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true).padding(.top, Space.s)
    }
    if saysItself {
      TechnicalDetails(id: "signing.exact", isOpen: opensFolds) { ExactText(text: change) }
    } else {
      if !words.isEmpty, ChangeWords.isDiff(change) {
        ChangeWords.theSame.padding(.top, Space.card)
      }
      WholeChange(text: change).padding(.top, Space.s)
      if ChangeWords.turns(change) != nil {
        TechnicalDetails(id: "signing.exact", isOpen: opensFolds) { ExactText(text: change) }
      }
    }
  }

  private var isRule: Bool { if case .policy = request { true } else { false } }
  private var limit: String? { if case .limit(let limit) = request { limit.limit } else { nil } }

  private func fullAccess(_ change: String) -> FullAccessWords? {
    guard case .policy = request else { return nil }
    return FullAccessWords(change)
  }
}

/// What full access does, what can go wrong and how to take it back. Each list of it is one tap away.
private struct FullAccessPage: View {
  let words: FullAccessWords
  let change: String
  let opensFolds: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: Space.ten) {
      ForEach(Array(words.news.enumerated()), id: \.offset) { _, line in
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
          Image(systemName: "plus").accessibilityLabel("New")
          sentence(line)
        }
      }
      ForEach(Array(words.consequences.enumerated()), id: \.offset) { _, line in sentence(line) }
    }
    .font(Letters.message).padding(.top, Space.m)
    .accessibilityElement(children: .contain).accessibilityIdentifier("signing.loosens")
    if !words.risks.isEmpty {
      SheetHeading("What can go wrong")
      VStack(alignment: .leading, spacing: Space.ten) {
        ForEach(Array(words.risks.enumerated()), id: \.offset) { _, line in sentence(line) }
      }
      .font(Letters.second).padding(.top, Space.s)
    }
    sentence(words.turnOff).font(Letters.second).foregroundStyle(Tint.text2).padding(.top, Space.l)
    SheetFold(
      "Everything it changes", hide: "Show less", id: "signing.everything", isOpen: opensFolds
    ) { ChangeSentences(text: change) }
    TechnicalDetails(id: "signing.exact", isOpen: opensFolds) { ExactText(text: change) }
  }

  private func sentence(_ words: String) -> some View {
    Text(address: MarkedText.attributed(words)).fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// One black pill that names the act, below it "Always" and "Not now". The pill is grey until the end of the page was
/// on screen.
struct SigningFoot: View {
  let model: SigningModel
  let isLive: Bool
  let turn: (ApprovalDecision) -> Void
  let toEnd: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(spacing: Space.tight) {
      // With the largest letters the buttons stand below the end, so nobody needs a way there.
      SigningNotes(model: model, toEnd: textSize.isAccessibilitySize ? nil : toEnd)
      if let note = model.note {
        Text(verbatim: note).font(Letters.message).foregroundStyle(Tint.ink)
          .multilineTextAlignment(.center).padding(.bottom, Space.s)
          .accessibilityIdentifier("signing.note")
        Pill("Done", size: .large, id: "signing.done") { model.dismiss() }
      } else if case .keys = model.content {
        Pill("Done", size: .large, id: "signing.done") { model.dismiss() }
      } else if case .refused = model.content {
        Pill("Close", size: .large, id: "signing.not_now") { model.dismiss() }
        StopRun(model: model)
      } else {
        SignPill(model: model, turn: turn)
        VStack(spacing: 0) { words }.disabled(model.isSigning)
      }
    }
    .padding(.top, Corner.menu)
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }

  @ViewBuilder private var words: some View {
    if let approval = model.approval {
      if model.handsOver {
        SheetWord("Not now", id: "signing.deny") { Task { await model.deny() } }
      } else if model.choice == .once {
        StandingChoices(model: model, approval: approval, height: Size.touch, turn: turn)
        pair {
          SheetWord("Not now", id: "signing.deny") { Task { await model.deny() } }
          if approval.choices.contains(.never) {
            // A rule for the time to come, which is signed like any other.
            SheetWord("Never allow this", id: "signing.never") {
              Task { await model.never() }
            }
            .disabled(!model.canSignNever(isLive: isLive))
          }
        }
      } else {
        SheetWord("Back", id: "signing.back") { turn(.once) }
      }
    } else {
      pair {
        // Sheets of what a bot does alone go on waiting. Only the button of their card that says so ends them.
        SheetWord(model.leave, id: "signing.not_now") { model.dismiss() }
        if model.change != nil {
          SheetWord("Decline", id: "signing.drop") { Task { await model.decline() } }
        }
      }
    }
  }

  /// Two words side by side, or below each other when the letters are large.
  private func pair(@ViewBuilder _ words: () -> some View) -> some View {
    let words = words()
    return ViewThatFits(in: .horizontal) {
      HStack(spacing: Space.xxl) { words }
      VStack(spacing: 0) { words }
    }
  }
}

/// Why the last try failed, or why the pill is grey. Without `toEnd` the way to the end stands elsewhere.
struct SigningNotes: View {
  let model: SigningModel
  let toEnd: (() -> Void)?

  var body: some View {
    if let problem = model.problem {
      Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
        .multilineTextAlignment(.center).accessibilityIdentifier("signing.problem")
    }
    if let hint = model.hint {
      if model.wasReadToTheEnd || model.handsOver {
        Text(hint).font(Letters.small).foregroundStyle(Tint.text2)
          .multilineTextAlignment(.center)
          .accessibilityIdentifier("signing.hint")
      } else if let toEnd {
        QuietAction(to: Text(hint), id: "signing.scroll", action: toEnd)
      }
    }
  }
}

/// Another device was first. The owner may have meant to say no.
struct StopRun: View {
  let model: SigningModel

  var body: some View {
    if model.canStop {
      SheetWord("Stop the run", .danger, id: "signing.stop_run") {
        Task { await model.stopRun() }
      }
      .disabled(model.isStopping)
    }
  }
}

/// The one black pill, with the act on it.
struct SignPill: View {
  let model: SigningModel
  let turn: (ApprovalDecision) -> Void

  var body: some View {
    if model.handsOver, let handOver = model.handOver {
      SendAgainPill(model: handOver)
    } else {
      toSign
    }
  }

  private var toSign: some View {
    Group {
      if model.isTaskFirst {
        // The whole act is read here, and what is allowed for the task on the page after it.
        Pill("Allow for this task", size: .large, id: "signing.choice.task") { turn(.task) }
      } else {
        Pill(model.isForGood ? .danger : .main, size: .large, id: "signing.approve") {
          Task { await model.sign() }
        } words: {
          PillWords(
            title: Text(address: MarkedText.attributed(title)),
            symbol: Compat.isPhone ? "faceid" : "touchid")
        }
      }
    }
    .disabled(!model.canSign)
  }

  private var title: String {
    if model.isTryOut { return "Would ask you here" }
    if model.isSigning { return "Signing" }
    switch model.content {
    case .decision(let approval, _):
      let again =
        !approval.earlier.isEmpty || approval.draftFlags.contains(.youReplied)
        || approval.mayHaveGone != nil || model.draft?.mayHaveGone != nil
      let act = again ? "Send anyway" : ActionWords.act(approval)
      return model.choice == .once ? act : "Allow, and \(ActionWords.inSentence(act))"
    case .renewal: return "Renew"
    case .mandate(let sheets, _): return MandateWords.act(sheets.map(\.offer))
    case .errand(let errand): return ErrandWords.act(errand)
    case .call: return CallWords.act
    case .textOrder(let card, _): return card.renewal == true ? "Renew" : "Allow these texts"
    case .limits: return "Allow these amounts"
    case .owner(let body, let change, _, let connector):
      if let connector { return ConnectorWords.act(connector) }
      return model.newBot == nil ? OwnerWords.act(body, change) : NewBotWords.button
    case .loading, .keys, .refused: return "One moment"
    }
  }
}

/// What leads to a permission that outlasts this act, a line for each. The whole act has to be read before anything is
/// allowed on top of it.
struct StandingChoices: View {
  let model: SigningModel
  let approval: VerifiedApproval
  let height: CGFloat
  let turn: (ApprovalDecision) -> Void

  var body: some View {
    if model.isTaskFirst {
      QuietAction(to: Text("Only this once"), id: "signing.approve") {
        Task { await model.sign() }
      }
      .frame(minHeight: height).disabled(!model.canSign)
    }
    ForEach(model.isTaskFirst ? [.always] : model.standingChoices, id: \.self) { choice in
      if choice != .once, let grant = approval.grant(for: choice, covering: []) {
        QuietAction(
          to: Text(
            MarkedText.attributed(
              choice == .task
                ? "For the rest of this task"
                : approval.selection?.offer.why == .number
                  ? "Change the number"
                  : GrantWords.always(grant, target: approval.content.target))
          ).exactly(),
          id: "signing.choice.\(choice.rawValue)"
        ) { turn(choice) }
        .frame(minHeight: height)
      }
    }
    .disabled(!model.wasReadToTheEnd)
  }
}
