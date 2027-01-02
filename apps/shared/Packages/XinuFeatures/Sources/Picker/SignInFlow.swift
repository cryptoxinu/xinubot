import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// The sign-ins at the companies of the models, as the Mac has them now. The app keeps none of it.
@MainActor @Observable
final class SignInsModel {
  @ObservationIgnored let host: any PickerHost
  private(set) var answer: ModelDoorsAnswer?
  private(set) var problem: String?
  private(set) var isBusy = false

  init(host: any PickerHost) { self.host = host }
  var isLive: Bool { host.link.isLive }

  func load() async {
    do {
      answer = try await host.modelDoors()
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func signIn(_ id: AccountId?) -> ModelSignIn? { answer?.signIns.first { $0.id == id } }
  func door(_ id: String?) -> ModelDoor? { answer?.doors.first { $0.id == id } }

  // MARK: Several accounts

  func signIns(of group: ModelAccountGroup) -> [ModelSignIn] {
    group.accounts.compactMap { signIn($0) }
  }

  /// The owner can put this one first at its company.
  func mayUse(_ signIn: ModelSignIn) -> Bool {
    let group = answer?.accounts?.groups.first { $0.accounts.contains(signIn.id) }
    return group?.maySwitch == true && signIn.account?.role == .backup && signIn.answers
      && signIn.mayBeUsed
  }

  /// Those that are in no group, as nobody has finished them.
  var loose: [ModelSignIn] {
    guard let answer, let accounts = answer.accounts else { return [] }
    let known = Set(accounts.groups.flatMap(\.accounts))
    return answer.signIns.filter { !known.contains($0.id) }
  }

  /// The one that the owner can go on with, while the active one rests and nothing moves by itself.
  func next(in group: ModelAccountGroup) -> ModelSignIn? {
    guard answer?.accounts?.switching == .manual, group.maySwitch else { return nil }
    let all = signIns(of: group)
    guard let active = all.first(where: { $0.account?.role == .active }), !active.answers else {
      return nil
    }
    return all.first { mayUse($0) }
  }

  func choose(_ switching: AccountSwitching) async {
    guard answer?.accounts?.switching != switching else { return }
    await bound(["switching": .string(switching.rawValue)])
  }

  /// Its company is asked there first from now on.
  func use(_ account: AccountId) async { await bound(["firstAccount": .string(account)]) }

  private func bound(_ change: JSONObject) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      _ = try await host.now(
        Mutation(kind: .other, route: "POST /models/automatic", body: change))
      await load()
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  /// What an act of a sign-in answered, before the next look.
  func take(_ signIn: ModelSignIn) {
    guard var answer else { return }
    if let at = answer.signIns.firstIndex(where: { $0.id == signIn.id }) {
      answer.signIns[at] = signIn
    } else {
      answer.signIns.append(signIn)
    }
    self.answer = answer
  }
}

/// One sign-in, from its door to its end: what the sheet shows now, and what a tap on it does. A key or a code of the
/// company stands here only while it is typed, and goes to the Mac alone.
@MainActor @Observable
final class SignInFlow {
  enum Page: Equatable {
    /// How it stands, or the door when there is no sign-in yet.
    case start
    /// Another key for one that is there.
    case key
    /// What the owner has read at the company, and for which spaces it is.
    case allow
    case removal
    /// Another name for it.
    case name
    /// The Mac has the key and keeps it aside.
    case aside
  }

  let model: SignInsModel
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private let pace: Duration
  @ObservationIgnored private let forget: Duration
  @ObservationIgnored private var forgetting: Task<Void, Never>?
  let doorId: String?
  private(set) var id: AccountId?
  private(set) var page = Page.start
  private(set) var isBusy = false
  private(set) var isDone = false
  private(set) var problem: String?
  @ObservationIgnored private var after: ActionEffect?
  /// What was in force when the picks below were set. What differs from it now is what the owner has changed.
  private(set) var signed: Signed?

  // What is typed and picked.
  var key = "" { didSet { if key != oldValue { typed() } } }
  /// What the page of a plan shows once, for the program on the Mac that waits for it.
  var code = "" { didSet { if code != oldValue { typed() } } }
  var address = "" {
    didSet { if !mayHaveNoKey { hasKey = true } }
  }
  var name = ""
  var hasKey = true
  var spaces: Set<Slug> = ["personal"]
  /// The spaces for which the owner says that the company does not train on what it is sent. Of a plan it is said for all.
  var confirmed: Set<Slug> = []
  var hasNoExtraUse = false
  /// Whose account it is and who pays, asked only on the computer of another person.
  var payer: SignInPayer?

  /// The same of all that is picked, said at once.
  var doesNotTrain: Bool {
    get { !confirmed.isEmpty && spaces.isSubset(of: confirmed) }
    set {
      // With a key it is said of the picked ones and of no space that is picked later.
      let all = signIn?.paid == .plan ? Set(allSpaces) : spaces
      confirmed = newValue ? confirmed.union(all) : confirmed.subtracting(all)
    }
  }

  /// `pace` is the time between two looks at a sign-in that somebody finishes elsewhere, and `forget` the time that an
  /// untouched key or code stays in the field.
  init(
    _ id: AccountId? = nil, door: String? = nil, model: SignInsModel, stage: Stage,
    pace: Duration = .seconds(2), forget: Duration = .seconds(120)
  ) {
    (self.id, doorId, self.model, self.stage) = (id, door, model, stage)
    (self.pace, self.forget) = (pace, forget)
  }

  private var host: any PickerHost { model.host }
  /// Who runs the computer, when it is not the owner's own.
  var hostName: String? { (host as? Workspace)?.hostedBy }
  var asksPayer: Bool { signIn?.payerAsk == true }
  var isLive: Bool { host.link.isLive }
  var signIn: ModelSignIn? { model.signIn(id) }
  var door: ModelDoor? { model.door(doorId) }
  /// The Mac has answered, and knows nothing of what this sheet was opened for: it was taken away elsewhere.
  var isGone: Bool { model.answer != nil && signIn == nil && door == nil }
  /// Those that everybody has, in the order in which a page asks about them.
  static let usualSpaces: [Slug] = ["personal", "work"]
  /// Those that the page asks about: the usual ones, and any other that may use it already.
  var allSpaces: [Slug] {
    let usual = Self.usualSpaces
    return usual + (signed?.spaces ?? []).filter { !usual.contains($0) }
  }

  /// What the owner has signed for a sign-in.
  struct Signed: Equatable {
    let spaces: [Slug]
    /// Where the word on training stands, space by space as the Mac has it stored.
    let confirmed: Set<Slug>
    let noExtraUse: Bool

    @MainActor init(_ signIn: ModelSignIn) {
      spaces = signIn.spaces ?? []
      noExtraUse = signIn.noExtraUse == true
      if signIn.paid == .plan {
        confirmed = signIn.trainsNot == true ? Set(SignInFlow.usualSpaces + spaces) : []
      } else {
        confirmed = Set(spaces).subtracting(SetUpModel.onlyPublic(signIn))
      }
    }
  }

  /// The picks begin with what is in force. They stay as the owner left them until that changes.
  private func learn() {
    guard let now = signIn.map({ Signed($0) }), now != signed else { return }
    signed = now
    spaces = now.spaces.isEmpty ? ["personal"] : Set(now.spaces)
    (confirmed, hasNoExtraUse) = (now.confirmed, now.noExtraUse)
    payer = asksPayer ? nil : signIn?.payer
  }

  // MARK: Reading

  /// Runs while the sheet is there. A sign-in that is finished in a browser, or a program that is being put in place,
  /// says nothing to the app, so it looks again.
  func follow() async {
    await look()
    if address.isEmpty { address = door?.address ?? "" }
    while !Task.isCancelled, isLive {
      do { try await Task.sleep(for: pace) } catch { return }
      guard !isBusy, signIn?.state == .waiting || signIn?.state == .gettingReady else { continue }
      await look()
    }
  }

  private func look() async {
    let before = signIn?.state
    await model.load()
    learn()
    // The program looks at a code, or finds that somebody is signed in already, without waiting for the owner.
    if before == .waiting || before == .gettingReady, signIn?.state == .works { goOn() }
  }

  /// After the sign-in comes the question what may use it. Where that is signed already, for this account, it is done.
  private func goOn() {
    guard let signIn else { return }
    learn()
    page = signIn.mayBeUsed ? .start : .allow
  }

  /// Something was wrong with it, and the owner may have put it right.
  func again() async { await work { await self.look() } }

  // MARK: Taps

  func show(_ page: Page) {
    problem = nil
    drop()
    if page == .allow { learn() }
    self.page = page
  }
  func close() { isDone = true }

  /// There is an account at this company already, so a name tells the two apart.
  var isAnother: Bool {
    model.answer?.accounts?.groups.contains { $0.door != nil && $0.door == doorId } == true
  }

  private func typed() {
    problem = nil
    forgetting?.cancel()
    guard !key.isEmpty || !code.isEmpty else { return }
    forgetting = Task { [weak self, forget] in
      try? await Task.sleep(for: forget)
      if !Task.isCancelled { self?.drop() }
    }
  }

  /// The app is no longer in front.
  func drop() { (key, code) = ("", "") }

  var canOpen: Bool {
    guard let door, isLive, !isBusy else { return false }
    let needsKey = door.asks.contains(.key) && hasKey
    return (!needsKey || !key.trimmed.isEmpty)
      && (!door.asks.contains(.address) || !address.trimmed.isEmpty)
      && (!door.asks.contains(.name) || !name.trimmed.isEmpty)
  }
  var mayHaveNoKey: Bool {
    if doorId == "claude-proxy" { return address.trimmed.hasPrefix("/") }
    return door?.asks.contains(.name) == true
  }

  /// Goes through the door: the sign-in is made, and its key handed over or its page opened.
  func open() async {
    guard let door, canOpen else { return }
    await work {
      var body: JSONObject = [:]
      if door.asks.contains(.name) || !self.name.trimmed.isEmpty {
        body["label"] = .string(self.name.trimmed)
      }
      if door.asks.contains(.address), self.address.trimmed != door.address {
        body["address"] = .string(self.address.trimmed)
      }
      if self.mayHaveNoKey, !self.hasKey { body["withoutKey"] = .bool(true) }
      let made = try await self.host.now(
        Mutation(kind: .other, route: "POST /models/doors/\(door.id)", body: body)
      ).read(ModelSignInAnswer.self).signIn
      // From here on it is there, and another try is one with this sign-in.
      self.id = made.id
      self.model.take(made)
      if made.paid == .plan {
        // It can be one that was begun before and came to nothing.
        if made.state == .signedOut || made.state == .failed { try await self.act("start") }
      } else if self.hasKey {
        try await self.handOver(made)
      } else {
        await self.model.load()
        self.goOn()
      }
    }
  }

  func handOver() async {
    guard let signIn, !key.trimmed.isEmpty else { return }
    await work { try await self.handOver(signIn) }
  }

  private func handOver(_ signIn: ModelSignIn) async throws {
    guard let place = signIn.keyName else { return }
    do {
      let counts = try await host.keep(secret: key.trimmed, as: .signIn(place))
      key = ""
      guard counts else {
        page = .aside
        return
      }
    } catch DaemonError.refused(let body) where body.code == .providerAuth {
      // The same key again would bring the same answer.
      show(.key)
      problem =
        "\(signIn.vendorName) did not take this key. Look whether all of it was copied, and that it is still valid."
      return
    } catch DaemonError.refused(let body) where body.code == .providerError {
      // It stays in the field, because a company shows a key only once.
      page = .key
      problem =
        "\(signIn.vendorName) did not answer, so this key was not tried and the one before stays. Try again in a moment."
      return
    }
    // The Mac looks whether the company takes it.
    await model.load()
    if self.signIn?.state == .works { goOn() } else { page = .start }
  }

  func start() async { await work { try await self.act("start") } }
  func giveUp() async { await work { try await self.act("cancel") } }

  /// The page shows its code once. It stays in the field only when it did not reach the Mac.
  func handIn() async {
    guard signIn?.takesCode == true, !code.trimmed.isEmpty else { return }
    await work {
      try await self.act("code", ["code": .string(self.code.trimmed)])
      self.code = ""
    }
  }

  /// `isSame`: nothing of the sign-in itself changes, so nothing new is asked about it.
  private func act(_ act: String, _ more: JSONObject = [:], isSame: Bool = false) async throws {
    guard let id else { return }
    // Another account may come in, and what was picked and not signed was picked for the one before.
    if act == "start" { signed = nil }
    var body = more
    body["act"] = .string(act)
    let answer = try await host.now(
      Mutation(kind: .other, route: "POST /models/sign-ins/\(id)", body: body)
    ).read(ModelSignInAnswer.self)
    model.take(answer.signIn)
    // A good code can be answered with a sign-in that works, and then nothing waits that would be looked at again.
    if answer.signIn.state == .works, !isSame { goOn() } else { page = .start }
  }

  // MARK: One of several

  func beginRename() {
    name = signIn?.label ?? ""
    show(.name)
  }
  var canRename: Bool { isLive && !isBusy && !name.trimmed.isEmpty }
  func rename() async {
    guard canRename else { return }
    let isTaken = model.answer?.signIns.contains {
      $0.id != id && $0.label.lowercased() == name.trimmed.lowercased()
    }
    guard isTaken != true else {
      problem = "Another sign-in has this name already."
      return
    }
    await work { try await self.act("rename", ["label": .string(self.name.trimmed)], isSame: true) }
  }

  func use() async {
    guard let id else { return }
    await work {
      _ = try await self.host.now(
        Mutation(
          kind: .other, route: "POST /models/automatic", body: ["firstAccount": .string(id)]))
      await self.model.load()
    }
  }

  func pause() async {
    guard let id else { return }
    await work {
      _ = try await self.host.now(Mutation(kind: .other, route: "POST /accounts/\(id)/pause"))
      await self.model.load()
    }
  }

  /// A pause ends with a signature alone. Its sheet comes when this one is gone.
  func resume() async {
    guard let id else { return }
    await work {
      guard self.host.canApprove else { throw WorkspaceError.cannotApprove }
      let item: JSONValue = .object([
        "kind": .string("thing_setting"), "key": .string("connection.\(id).paused"),
        "value": .bool(false),
      ])
      let pending = try await self.host.now(
        Mutation(kind: .other, route: "POST /policy/pending", body: ["items": .array([item])])
      ).read(PolicyPendingAnswer.self)
      await self.model.load()
      guard pending.inForce != true else { return }
      self.after = .sign(
        .owner(
          .policy(
            OwnerPolicy(
              expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: pending.pendingId,
              diffDigest: pending.diffDigest, policyVersion: pending.policyVersion,
              automations: pending.automations))))
      self.isDone = true
    }
  }

  func browse() async {
    guard let url = signIn?.verificationUrl.flatMap(URL.init(string:)), url.scheme == "https"
    else { return }
    _ = await host.browse(url)
  }

  /// The picked spaces, in the order of the page.
  var picked: [Slug] { allSpaces.filter(spaces.contains) }

  /// No space is left of those that may use it now.
  var turnsOff: Bool { spaces.isEmpty && signed?.spaces.isEmpty == false }

  private func names(_ spaces: [Slug]) -> String {
    spaces.map { Words.space($0) }.formatted(.list(type: .and).locale(Locale(identifier: "en_GB")))
  }

  var accessAction: String {
    if turnsOff { return "Turn off access for all bots" }
    if losingAccess != nil { return "Change bot access" }
    let selected = picked
    if selected.isEmpty { return "Allow access" }
    if selected.count > 2 { return "Allow bots in \(selected.count) spaces" }
    return "Allow bots in \(names(selected))"
  }

  var losingAccess: String? {
    let removed = (signed?.spaces ?? []).filter { !spaces.contains($0) }
    return removed.isEmpty ? nil : "Bots in \(names(removed)) will lose access."
  }

  /// Why the button of the page is grey, in the words of what is still to be tapped.
  var missing: String? {
    guard let signIn, isLive, !isBusy, !canAllow else { return nil }
    if spaces.isEmpty { return "Pick first who may use it." }
    if asksPayer, payer == nil { return "Say first whose account this is and who pays." }
    if signIn.paid == .plan && signIn.extraUseAsk == nil {
      return "The question about extra use is missing. You can’t allow this plan yet."
    }
    if doesNotTrain { return "Check the statement about paid extra use." }
    if hasNoExtraUse { return "Check the statement about training." }
    return "Check both statements about training and paid extra use."
  }

  /// A plan answers nothing before both of its questions have a yes. With a key only public things go there without one.
  /// To turn it off asks nothing.
  var canAllow: Bool {
    guard let signIn, isLive, !isBusy else { return false }
    guard !spaces.isEmpty else { return turnsOff }
    if asksPayer, payer == nil { return false }
    return signIn.paid != .plan || (signIn.extraUseAsk != nil && doesNotTrain && hasNoExtraUse)
  }

  /// One signature for all of it, those models that come later too.
  func allow() async {
    guard let signIn, canAllow else { return }
    var allow = ModelAllow(profile: signIn.id, spaces: picked)
    allow.without = (signed?.spaces ?? []).filter { !spaces.contains($0) }
    if !turnsOff {
      allow.every = true
      let yes = picked.filter(confirmed.contains)
      if yes.count == picked.count {
        allow.trainsNot = true
      } else if yes.isEmpty {
        // A yes that was taken back is said too. One that never was is left out.
        let had = signed?.confirmed ?? []
        allow.trainsNot = picked.contains(where: had.contains) ? false : nil
      } else {
        allow.trainsNotIn = yes
      }
      allow.noExtraUse = signIn.paid == .plan && hasNoExtraUse && signed?.noExtraUse != true
      allow.payer = asksPayer ? payer : nil
    }
    await work {
      if let effect = try await allow.staged(at: self.host) { self.after = effect }
      self.isDone = true
    }
  }

  func remove() async {
    guard let id else { return }
    await work {
      _ = try await self.host.now(
        Mutation(kind: .other, route: "DELETE /models/sign-ins/\(id)"))
      await self.model.load()
      self.isDone = true
    }
  }

  // MARK: Helpers

  private func work(_ steps: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    problem = nil
    defer { isBusy = false }
    do { try await steps() } catch is CancellationError {} catch { problem = Self.words(error) }
  }

  private static func words(_ error: any Error) -> String {
    if case DaemonError.refused(let body) = error, body.code == .invalidArgument {
      return "Your Mac did not take this: \(body.message)."
    }
    return Words.problem(error)
  }

  /// The sheet is gone.
  func closed() {
    drop()
    let stage = stage
    let after = after
    self.after = nil
    if let after { Task { await stage.perform(after, card: nil) } }
  }
}

extension ModelSignIn {
  /// It would answer now.
  var answers: Bool { account?.status == .available || account?.status == .nearLimit }
  /// All that the owner has to sign for it is signed. Of a plan that is also what was said of its account, which another
  /// account begins without.
  var mayBeUsed: Bool {
    spaces?.isEmpty == false && payerAsk != true
      && (paid != .plan || (trainsNot == true && noExtraUse == true))
  }
}

extension String {
  fileprivate var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
