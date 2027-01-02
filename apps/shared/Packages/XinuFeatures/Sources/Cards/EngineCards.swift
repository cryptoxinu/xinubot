import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

/// A website wants to know that a person is there. The bot does not go on by itself.
public enum ChallengeModule: CardModule {
  public static let kind = CardKind.challenge

  public static func model(_ card: CardRecord) throws -> ChallengeCard {
    guard case .challenge(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: ChallengeCard, _ status: CardStatus) -> [CardAction] {
    [
      CardAction(
        id: "done", title: "Done at the Mac", style: .main,
        effect: .answer(CardAnswerBody(action: "done_at_mac"))),
      CardAction(
        id: "give_up", title: "Give up",
        effect: .answer(CardAnswerBody(action: "give_up"))),
    ]
  }

  public static func row(_ model: ChallengeCard, _ context: CardContext) -> some View {
    AtTheMac(
      symbol: "hand.raised",
      what: Text(address: MarkedText.attributed("A check on \(model.site)")),
      why: Text(MarkedText.attributed(model.reason)))
  }

  public static func detail(_ model: ChallengeCard, _ context: CardContext) -> some View {
    row(model, context)
  }
}

public enum SignInModule: CardModule {
  public static let kind = CardKind.signIn

  public static func model(_ card: CardRecord) throws -> SignInCard {
    guard case .signIn(let body) = card.body else { throw WrongBody() }
    return body
  }

  /// A connection is signed in from here (`SignInPart`). One without a name is the plan of a company of models, whose
  /// sheet does all of it.
  public static func actions(_ model: SignInCard, _ status: CardStatus) -> [CardAction] {
    // Its buttons need the id of the card (`SignInPart`).
    if model.of == .site { return [] }
    let sheet = SignInsSurface.route(to: model.accountId)
    let again = CardAction(
      id: "sign_in", title: "Sign in again", style: .main,
      effect: .open(surface: sheet.surface, sheet.parameters))
    let later = CardAction(
      id: "give_up", title: "Not now", effect: .answer(CardAnswerBody(action: "give_up")))
    return model.name == nil ? [again, later] : [later]
  }

  @ViewBuilder public static func row(_ model: SignInCard, _ context: CardContext) -> some View {
    if let site = model.site, model.of == .site {
      SiteRow(site: site, reason: model.reason)
    } else if let name = model.name {
      HStack(alignment: .top, spacing: Space.m) {
        VaultFace(service: name)
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(address: MarkedText.attributed(name)).font(Letters.message.medium)
            .foregroundStyle(Tint.ink)
          Text(address: MarkedText.attributed(ConnectionWords.card(model, name)))
            .font(Letters.second).foregroundStyle(Tint.text2)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .accessibilityElement(children: .combine)
    } else {
      ModelSignInRow(id: model.accountId, why: words(model.reason), stage: context.stage)
    }
  }

  public static func detail(_ model: SignInCard, _ context: CardContext) -> some View {
    row(model, context)
  }

  static func words(_ reason: String) -> String {
    switch reason {
    case "expired": "The sign-in expired."
    case "revoked": "The access was taken back at the service."
    case "denied_by_owner": "The access was refused in the last try."
    case "more_access_needed": "The bot needs one more permission for this."
    case "client_not_accepted", "issuer_changed": "The service does not accept this connection."
    case "server_unreachable": "The service cannot be reached."
    case "turned_away": "The service lets nobody in for now."
    case "key_missing", "key_rejected": "The key for this account is missing or not accepted."
    case "admin_must_approve": "An administrator has to allow this first."
    case "setup_incomplete": "The set-up of this account is not finished."
    case "host_permission": "Your Mac has to give a permission first."
    default: "This account needs a new sign-in."
    }
  }
}

/// What the sign-ins of the models are called. A card has nothing but the id of one, which says nothing to the owner,
/// so the Mac is asked.
@MainActor @Observable final class SignInNames {
  var known: [AccountId: String] = [:]

  static func on(_ stage: Stage) -> SignInNames { stage.one("sign_in.names") { SignInNames() } }

  /// Without an answer the card keeps the words it has, which are true of each of them.
  func ask(_ host: any StageHost) async {
    guard let answer = try? await (host as? any PickerHost)?.modelDoors() else { return }
    known = Dictionary(answer.signIns.map { ($0.id, $0.label) }) { first, _ in first }
  }
}

private struct ModelSignInRow: View {
  private let id: AccountId
  private let why: String
  private let stage: Stage
  @State private var names: SignInNames

  init(id: AccountId, why: String, stage: Stage) {
    self.id = id
    self.why = why
    self.stage = stage
    _names = State(initialValue: .on(stage))
  }

  var body: some View {
    TileRow(
      "person.badge.key",
      title: names.known[id].map { Text(verbatim: $0).exactly() } ?? Text("One of your sign-ins"),
      line: Text(why)
    )
    .task { await names.ask(stage.host) }
  }
}

private struct AtTheMac: View {
  let symbol: String
  let what: Text
  let why: Text

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      TileRow(symbol, title: what, line: why.exactly())
      NoteLine(symbol: "desktopcomputer", text: Text("Finish this at your Mac"))
    }
  }
}

/// Something a bot would like to keep: a fact, a rule, a change of its own files.
public enum ProposalModule: CardModule {
  public static let kind = CardKind.proposal

  public static func model(_ card: CardRecord) throws -> ProposalCard {
    guard case .proposal(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: ProposalCard, _ status: CardStatus) -> [CardAction] {
    // A figure is decided only after matching its revision to the open offer and the tracker.
    guard model.metricRev == nil else { return [] }
    // Values of the owner's own tables, each of which stays as it is unless it is taken. No signature is asked for.
    if model.items != nil {
      return [
        CardAction(id: "take_all", title: "Take all", style: .main, effect: take(model, but: [])),
        CardAction(
          id: "take_none", title: "Take none",
          effect: .now(
            Mutation(
              kind: .other, route: "POST /proposals/\(model.proposalId)/resolve",
              body: ["decision": .string("reject")]))),
      ]
    }
    func decide(_ decision: String, _ more: JSONObject = [:]) -> ActionEffect {
      .now(
        Mutation(
          kind: .other, route: "POST /proposals/\(model.proposalId)/resolve",
          body: more.merging(["decision": .string(decision)]) { $1 }),
        orSign: decision == "accept"
          ? .owner(
            .proposal(
              OwnerProposal(
                expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: model.proposalId,
                diffDigest: sha256Hex(model.diff), confirmReplace: model.contradicts != nil)))
          : nil)
    }
    // The daemon says so, and no text that a bot wrote.
    if model.fullAccess == true {
      return [
        CardAction(id: "keep", title: "Turn on", style: .main, effect: decide("accept")),
        CardAction(id: "drop", title: "Not now", effect: decide("reject")),
      ]
    }
    if let task = model.task {
      let (yes, no) = ProposedTaskWords.answers(task)
      return [
        CardAction(id: "keep", title: yes, style: .main, effect: decide("accept")),
        CardAction(id: "drop", title: no, effect: decide("reject")),
      ]
    }
    if let rule = model.rule, model.contradicts == nil {
      let isOffer = rule.offer != nil
      let tries = RuleText.tries(rule).map {
        CardAction(id: "try", title: "Try it now", effect: .atHome($0))
      }
      return [
        CardAction(
          id: "keep", title: isOffer ? "Make it" : "Turn it on", style: .main,
          effect: decide("accept"))
      ] + (tries.map { [$0] } ?? []) + [
        // The no to an offer has no end, so it says that.
        CardAction(
          id: "drop", title: isOffer ? "Do not offer again" : "Not now", effect: decide("reject"))
      ]
    }
    let drop = CardAction(id: "drop", title: "Decline", effect: decide("reject"))
    guard model.contradicts != nil else {
      let title: LocalizedStringResource =
        if NewBotText.begins(model.diff) { "Make it" } else if ChangeWords.isDiff(model.diff) {
          "Accept changes"
        } else { "Keep" }
      return [CardAction(id: "keep", title: title, style: .main, effect: decide("accept")), drop]
    }
    // Replacing something that is believed today is a step of its own.
    return [
      CardAction(
        id: "replace", title: "Replace", style: .main,
        effect: decide("accept", ["confirmReplace": .bool(true)]),
        confirm: "Replace what is believed now?"),
      drop,
    ]
  }

  /// Takes what is offered without the lines of these ids.
  static func take(_ model: ProposalCard, but left: Set<String>) -> ActionEffect {
    let drop = (model.items ?? []).map(\.id).filter(left.contains)
    var body: JSONObject = ["decision": .string("accept")]
    if !drop.isEmpty { body["drop"] = .array(drop.map { .string($0) }) }
    return .now(
      Mutation(
        kind: .other, route: "POST /proposals/\(model.proposalId)/resolve", body: body))
  }

  @ViewBuilder
  public static func row(_ model: ProposalCard, _ context: CardContext) -> some View {
    if model.metricRev != nil, context.isOpen {
      MetricProposalView(focus: .card(model), stage: context.stage)
        .disabled(context.stage.busy.contains(context.card.id))
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        if let rule = model.rule {
          RuleCard(rule: rule, context: context)
        } else if let line = model.oneLine, !line.isEmpty {
          Text(MarkedText.attributed(line))
        } else if model.task == nil {
          content(model)
        }
        if let task = model.task {
          ProposedTaskNote(task: task, diff: model.diff, isWhole: false)
          if ProposedTaskWords.hasMore(task) {
            QuietAction(to: Text("Show all"), id: "proposal.all", action: context.open)
          }
        }
        if let items = model.items {
          ProposalTicks(model: model, items: items, limit: ticksInThread, context: context)
        }
        changes(model, context)
        if let old = model.known {
          NoteLine(symbol: "arrow.triangle.swap", text: Text("Now believed: \(old)"))
        }
      }
    }
  }

  @ViewBuilder
  public static func detail(_ model: ProposalCard, _ context: CardContext) -> some View {
    if model.metricRev != nil, context.isOpen {
      MetricProposalView(focus: .card(model), stage: context.stage)
        .disabled(context.stage.busy.contains(context.card.id))
    } else {
      VStack(alignment: .leading, spacing: Space.m) {
        if let rule = model.rule {
          RuleCard(rule: rule, context: context)
        } else if let line = model.oneLine, !line.isEmpty {
          Text(MarkedText.attributed(line))
        }
        if let items = model.items {
          ProposalTicks(model: model, items: items, limit: nil, context: context)
        } else {
          content(model)
        }
        changes(model, context)
        if let old = model.known { FieldLine("Now believed", old) }
      }
    }
  }

  @MainActor @ViewBuilder
  private static func content(_ model: ProposalCard) -> some View {
    if let task = model.task {
      ProposedTaskNote(task: task, diff: model.diff)
    } else {
      ProposalText(model.diff)
    }
  }

  private static let ticksInThread = 5

  /// The way to what was changed in the row that it is about.
  @MainActor @ViewBuilder
  private static func changes(_ model: ProposalCard, _ context: CardContext) -> some View {
    if let record = model.recordId, context.stage.catalog.hasSurface(RecordChangesSurface.id) {
      QuietAction(to: Text(RecordWords.title), id: "proposal.changes") {
        context.perform(RecordChangesSurface.open([(record, "")]))
      }
    }
  }
}

/// The lines that the owner may leave out. Once one is, a button takes the others.
private struct ProposalTicks: View {
  let model: ProposalCard
  let items: [ProposalItem]
  /// More than this are chosen on the full screen, where all of them stand.
  let limit: Int?
  let context: CardContext
  @State private var left: Set<String> = []

  private var isWhole: Bool { items.count <= limit ?? items.count }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(items.prefix(limit ?? items.count), id: \.id) { item in
        if isWhole, context.isOpen {
          AnswerRow(
            Text(MarkedText.attributed(item.text)).exactly(), isPicked: !left.contains(item.id),
            id: "tick.\(item.id)"
          ) {
            if left.remove(item.id) == nil { left.insert(item.id) }
          }
        } else {
          Text(MarkedText.attributed(item.text)).exactly().font(Letters.second)
            .padding(.vertical, Space.tight)
        }
      }
      if !isWhole {
        QuietAction(
          to: Text("All \(items.count) changes"), id: "proposal.all", action: context.open)
      } else if context.isOpen, !left.isEmpty, left.count < items.count {
        Pill("Take \(items.count - left.count) of \(items.count)", .pale, id: "proposal.take") {
          context.perform(ProposalModule.take(model, but: left))
        }
        .padding(.top, Space.s)
      }
    }
  }
}

public enum NoticeModule: CardModule {
  public static let kind = CardKind.notice
  /// The answer to the notice of a new device (R-333).
  static let notMe = NoticeAction.notMe.rawValue
  /// Files of the owner that a bot changed. They can be put back for as long as the daemon keeps the buttons, also after
  /// the OK.
  static let filesChanged = "files_changed"
  /// Long work that does not go on by itself.
  static let longWork = "long_work_waits"
  /// The way of the bot's Mac to the internet is closed, for it did more than a person does.
  static let ownMacPace = "own_mac_pace"
  /// The connection to the model broke before the answer was complete. The tap sends the same order again.
  static let connectionBroke = "connection_broke"
  /// Tries of others share this notice, so a tap says which of them the owner had before them.
  static let whoTried = "who_tried"
  /// Notices about accounts. "Open" leads to the page where each of them can be repaired.
  static let ofConnections: Set<String> = ["connections_need_you", "connection_moved"]

  public static func model(_ card: CardRecord) throws -> NoticeCard {
    guard case .notice(let body) = card.body else { throw WrongBody() }
    return body
  }

  public static func actions(_ model: NoticeCard, _ status: CardStatus) -> [CardAction] {
    let main = [NoticeAction.runNow, .answerNow, .goOn, .ack].first(where: model.actions.contains)
    return model.actions.compactMap { action in
      // One tap, for it may be urgent. The daemon knows which device the card is about and revokes it.
      if action.rawValue == notMe {
        return CardAction(
          id: "not_me", title: "This was not me", style: .destructive,
          effect: .answer(CardAnswerBody(action: notMe)))
      }
      if action == .open, model.code == "folder_moved" {
        return CardAction(
          id: action.rawValue, title: "Share folder", style: .main,
          effect: .open(surface: Stage.folderSurface, [:]))
      }
      if action == .open, let place = model.opens {
        return Self.way(to: place).map {
          CardAction(id: action.rawValue, title: "Open", style: .main, effect: $0)
        }
      }
      if action == .open, ofConnections.contains(model.code) {
        return CardAction(
          id: action.rawValue, title: "Open", style: .main,
          effect: .open(surface: ConnectionsSurface.id, [:]))
      }
      // More money is given with a signature and in no other way.
      if action == .raise, let raise = model.raise {
        return Self.raising(raise, id: action.rawValue)
      }
      if action == .readCodes { return model.codes.map(CodeWords.action) }
      let title: LocalizedStringResource? =
        switch action {
        case .ack: model.codes == nil ? "Got it" : "Not now"
        case .undo: "Undo"
        case .undoAll: "Undo all"
        case .keep: "Keep"
        case .raise: "Raise"
        case .open: "Open"
        case .answerNow: "Answer now"
        case .goOn:
          switch model.code {
          case connectionBroke: "Try again"
          case ownMacPace: "Let it go on"
          default: "Go on"
          }
        case .stopHere: "End the job"
        case .runNow: "Run it now"
        case .other: model.other.map { "\($0.label)" }
        case .follow: "Keep in step"
        case .unfollow: "Stop following"
        case .useNow: "Use the sheet as it is now"
        case .lookAgain: "Look again"
        case .notThere: "It is not there"
        case .notDone: "It was not done"
        case .iKnowThem: "I know them"
        case .notMe, .readCodes, .unknown: nil
        }
      return title.map {
        CardAction(
          id: action.rawValue, title: $0,
          style: action == .stopHere
            ? .destructive
            : action == main && !ofConnections.contains(model.code) && !opensPage(model)
              && model.codes == nil
              ? .main : .plain,
          effect: .answer(CardAnswerBody(action: action.rawValue, about(model, action))),
          confirm: action == .stopHere ? "End this job? What is done stays done." : nil,
          afterAnswer: (model.code == filesChanged && [.undo, .undoAll].contains(action))
            || (model.code == whoTried && action == .undo))
      }
    }
  }

  private static func about(_ model: NoticeCard, _ action: NoticeAction) -> JSONObject {
    guard model.code == whoTried, action != .ack, let id = model.opens?.id else { return [:] }
    return ["about": .string(id)]
  }

  /// One tap signs all that stands in the way of the work. The button names one amount, and the sheet each of several.
  private static func raising(_ raise: NoticeRaise, id: String) -> CardAction {
    func limit(_ name: String, _ run: RunId?, _ ceiling: Int) -> OwnerLimit {
      OwnerLimit(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", limit: name, runId: run,
        ceilingMicro: ceiling)
    }
    let first = limit(raise.limit.rawValue, raise.runId, raise.ceilingMicro)
    guard let also = raise.also, !also.isEmpty else {
      return CardAction(
        id: id, title: "Raise to \(OwnerWords.money(raise.ceilingMicro))", style: .main,
        effect: .sign(.owner(.limit(first))))
    }
    return CardAction(
      id: id, title: also.count == 1 ? "Raise both" : "Raise all", style: .main,
      effect: .sign(
        .limits([first] + also.map { limit($0.limit.rawValue, $0.runId, $0.ceilingMicro) })))
  }

  /// What the button of a notice opens. Nil for a place that this version does not know: then there is no button.
  static func way(to place: NoticePlace) -> ActionEffect? {
    switch place.place {
    case .connectionSheet:
      guard case .string(let service)? = place.values?["service"] else { return nil }
      // This one is about the newest posts of an account that is connected already.
      if service == "x", case .string(let account)? = place.values?["account"] {
        return XLookSurface.open(account)
      }
      var parameters = ["service": service]
      if case .string(let space)? = place.values?["space"] { parameters["space"] = space }
      return .open(surface: ConnectionsSurface.id, parameters)
    case .importFolder:
      guard case .string(let space)? = place.values?["space"] else { return nil }
      var into: Slug?
      if case .string(let bot)? = place.values?["into"] { into = bot }
      return open(ImportSurface.picker(space: space, into: into))
    case .importList:
      guard case .string(let id)? = place.values?["import"] else { return nil }
      return open(ImportSurface.list(id))
    case .editorAt:
      let values = (place.values ?? [:]).compactMapValues { value -> String? in
        switch value {
        case .string(let text): text
        case .integer(let number): String(number)
        default: nil
        }
      }
      return RuleAsk(values) == nil ? nil : .open(surface: Stage.ruleSurface, values)
    case .host: return open(HostSurface.page)
    case .hostRestart:
      var back: Millis?
      if case .integer(let at)? = place.values?["expectedBackAt"] { back = Millis(at) }
      return open(HostSurface.restart(backAt: back))
    // The notice stays open until that page has done its work.
    case .lostDevice: return .open(surface: VaultOpeners.id, place.id.map { ["device": $0] } ?? [:])
    case .vaultPhoto:
      guard VaultScan.isOn, case .string(let blob)? = place.values?["blob"],
        case .string(let message)? = place.values?["message"]
      else { return nil }
      return open(VaultPhoto.route(blob, in: message))
    case .vaultSent:
      guard VaultSent.isOn, case .string(let account)? = place.values?["account"],
        case .string(let message)? = place.values?["message"]
      else { return nil }
      var from = ""
      if case .string(let sender)? = place.values?["from"] { from = sender }
      return open(VaultSent.route(VaultGivenSent(account: account, message: message), from: from))
    case .vaultTurnOn: return .open(surface: VaultTurnOn.id, place.id.map { ["item": $0] } ?? [:])
    case .call: return place.id.map(CallSurface.open)
    case .vaultUnseen: return .open(surface: VaultUnseenSheet.id, [:])
    case .vaultItem: return place.id.map { open(VaultItemSheet.route($0)) }
    case .closedRequests: return open(ClosedRequestsSurface.page)
    case .attempts: return open(AttemptsSurface.page)
    case .routines: return open(RoutinesSurface.route())
    case .wiki:
      guard case .string(let space)? = place.values?["space"] else { return nil }
      guard case .string(let page)? = place.values?["page"] else {
        return open(WikiSurface.route(space))
      }
      return open(WikiPageSurface.route(page, in: space))
    case .routines: return open(RoutinesSurface.route())
    case .closedRequests, .attempts, .unknown: return nil
    }
  }
  private static func open(_ route: SurfaceRoute) -> ActionEffect {
    .open(surface: route.surface, route.parameters)
  }
  /// The picker that the owner has just asked for in this chat.
  private static func asksForFolder(_ model: NoticeCard) -> SurfaceRoute? {
    guard model.opens?.place == .importFolder,
      case .open(let surface, let parameters)? =
        model.opens.flatMap(way)
    else { return nil }
    return SurfaceRoute(surface: surface, parameters: parameters)
  }
  static func opensPage(_ model: NoticeCard) -> Bool {
    model.opens.flatMap(way) != nil
  }
  /// It says so where the button would stand.
  static func isUnknown(_ model: NoticeCard) -> Bool {
    model.opens.map { way(to: $0) == nil } ?? false
  }

  public static func row(_ model: NoticeCard, _ context: CardContext) -> some View {
    let look = look(model.code)
    return VStack(alignment: .leading, spacing: Space.ten) {
      HStack(alignment: .firstTextBaseline, spacing: Space.ten) {
        Image(systemName: look.symbol).foregroundStyle(look.isUrgent ? Tint.danger : Tint.text2)
          .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(MarkedText.attributed(model.text)).fixedSize(horizontal: false, vertical: true)
          if opensPage(model), let chips = model.chips, !chips.isEmpty {
            Text(verbatim: chips.map(\.title).formatted(.list(type: .and))).exactly()
              .font(Letters.second).foregroundStyle(Tint.text2)
          }
        }
      }
      // What came from a file has its way back here. Of what a page is about, the names are enough.
      if model.opens == nil, let chips = model.chips, !chips.isEmpty {
        SavedFromFile(chips: chips, context: context)
      }
      if isUnknown(model), context.isOpen {
        Text("This version of the app cannot open it. Update Xinu Bot on this device.")
          .font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .modifier(
      OpensPicker(
        card: context.card, route: asksForFolder(model), stage: context.stage,
        isWanted: context.isInTalk && context.isOpen))
  }

  public static func detail(_ model: NoticeCard, _ context: CardContext) -> some View {
    row(model, context)
  }

  private static func look(_ code: String) -> (symbol: String, isUrgent: Bool) {
    if code.contains("audit") || code.contains("security") || code.contains("signature") {
      return ("exclamationmark.triangle", true)
    }
    if code == longWork { return ("pause.circle", false) }
    if code == "talk_awake" { return ("sunrise", false) }
    if code == "host_battery_low" { return ("battery.25percent", true) }
    if code.hasPrefix("host_") { return ("display", false) }
    if code.hasPrefix("vault_") { return ("lock", false) }
    if code.contains("device") { return ("key", true) }
    if code.contains("budget") || code.contains("limit") || code.contains("flood") {
      return ("gauge.with.dots.needle.67percent", true)
    }
    return ("info.circle", false)
  }
}
