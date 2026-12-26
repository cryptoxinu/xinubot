import Foundation
import Observation
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVaultBox
import XinuVerify

public enum WorkspaceError: Error, Equatable {
  case tooLarge
  /// One message has more bytes than the daemon takes.
  case messageTooLong(Int)
  /// This device has no approval key, or its key died with a change of the enrolled face.
  case cannotApprove
  /// The owner closed Face ID. Nothing was signed.
  case notSigned
  /// What was signed changed or was answered while Face ID was asked. The signature is gone.
  case askedNoLonger
  case wrongBytes
}

/// Everything the screens need while the app is paired and open. No screen gets a key: signing goes through `decide`,
/// `renew` and `submit`, and each shows Face ID.
@MainActor @Observable
public final class Workspace {
  public nonisolated static let largestFile = 50 * 1024 * 1024
  /// So long after the last touch the daemon hears that nobody is there.
  static let idleAfter: Duration = .seconds(60)
  /// One message as it is sent, files not counted.
  public static let largestMessage = 1_000_000
  /// Room for the revision and the id of the operation.
  private static let messageMargin = 128

  public nonisolated let store: Store
  /// The notices of the system.
  public nonisolated let notices: any Notifier
  public let ownerState: OwnerState
  public let outbox: any Outbox
  public let live: LiveTexts
  /// What the stream says of the house.
  public let house: HouseFeed
  public let deviceId: DeviceId
  /// The vault. It is there for as long as the workspace.
  public private(set) var secrets: VaultDesk!
  public private(set) var link: LinkState = .connecting
  public private(set) var lastContact: Date?
  /// False when there is no approval key or when the enrolled face changed.
  public private(set) var canApprove: Bool
  /// The Face ID prompt of a signature is up. It makes the app inactive for a moment.
  @ObservationIgnored private(set) var isAskingOwner = false

  @ObservationIgnored public let now: @Sendable () -> Date
  /// `VaultSetUp.isOn`, except in tests and the demo.
  @ObservationIgnored public let setsUpVault: Bool
  @ObservationIgnored let engine: SyncEngine
  @ObservationIgnored private let vault: any KeyVault
  @ObservationIgnored private let keys: KeyRef
  /// The key of Xinu Host from the QR code, under which it says whom the vault may be closed for.
  @ObservationIgnored let hostSignPub: String?
  @ObservationIgnored private let links: any LinkOpener
  /// Nil when the daemon has it.
  @ObservationIgnored private let secret: Secret?
  @ObservationIgnored let clock: any Clock<Duration>
  /// When the last thing at home was asked for.
  @ObservationIgnored var lastTap = ContinuousClock.now
  @ObservationIgnored private var watching: [Task<Void, Never>] = []
  @ObservationIgnored private var idling: Task<Void, Never>?

  init(
    platform: Platform, store: Store, identity: Identity, transport: any Transport,
    clock: any Clock<Duration>, now: @escaping @Sendable () -> Date, setsUpVault: Bool,
    onEpoch: @escaping @Sendable (Int) async -> Void,
    onRevoked: @escaping @Sendable () async -> Void,
    onSecret: @escaping @Sendable () async -> Void
  ) throws {
    let signers = try platform.keys.signers(identity.keys)
    self.store = store
    self.now = now
    self.setsUpVault = setsUpVault
    vault = platform.keys
    keys = identity.keys
    hostSignPub = identity.hostSignPub
    links = platform.links
    notices = platform.notifier
    self.clock = clock
    deviceId = identity.deviceId
    canApprove = signers.approval != nil
    live = LiveTexts()
    house = HouseFeed()
    engine = SyncEngine(
      store: store,
      daemon: Daemon(
        transport: transport, signer: signers.device, deviceId: identity.deviceId,
        daemonPub: identity.daemonPub, epoch: identity.epoch, now: now),
      notifier: platform.notifier, live: live, house: house, clock: clock, onEpoch: onEpoch,
      onRevoked: onRevoked)
    secret =
      identity.gaveSecret == true
      ? nil : Secret(vault: platform.keys, keys: identity.keys, given: onSecret)
    ownerState = OwnerState(store: store, engine: engine, clock: clock)
    outbox = StoreOutbox(store: store, engine: engine, now: now)
    secrets = VaultDesk(workspace: self, store: store, engine: engine, clock: clock)
  }

  func open() async {
    let ownerState = ownerState
    let store = store
    // The engine keeps this for its whole life, and `ownerState` keeps the engine.
    await engine.whenLive { [weak ownerState] in
      let threads = (try? await store.threadsWithUnsentText()) ?? []
      await ownerState?.resume(threads)
    }
    // Also after a hole or a snapshot, for which the link never says that it was away.
    await engine.whenLive { [weak secrets] in await secrets?.refresh() }
    if let secret {
      await engine.whenLive { [weak engine] in
        guard let engine else { return }
        await secret.give(to: engine)
      }
    }
    let states = await engine.state
    watching = [
      Task { [weak self] in
        for await state in states { self?.link = state }
      },
      Task { [weak self] in
        for await link in store.observeLink() {
          self?.lastContact = link.lastContact.map(Date.init(millis:))
        }
      },
      Task { [engine] in
        for await _ in await engine.daemon.transport.pathChanges { await engine.pathChanged() }
      },
      Task { [engine] in
        let changes = NotificationCenter.default.notifications(named: .NSSystemClockDidChange)
        for await _ in changes.map({ _ in }) { await engine.clockChanged() }
      },
    ]
    secrets.open()
    await engine.start()
    await touched()
  }

  /// This pairing, for the one that may take its place after a restore.
  var former: FormerMac {
    FormerMac(
      waiting: { [store] in
        let left = (try? await store.outbox()) ?? []
        // What the earlier daemon took may be missing from the backup, so it waits too.
        return left.count {
          $0.mutation.kind == .message && [.queued, .sending, .accepted, .held].contains($0.state)
        }
      },
      answers: { [engine] in
        let daemon = await engine.daemon
        do {
          try await daemon.hello()
          return true
        } catch DaemonError.tooOld { return true } catch { return false }
      },
      pause: { [engine] id in
        let order: JSONObject = ["clientOpId": .string(id.uuidString.lowercased())]
        let _: JSONObject = try await engine.daemon.call("POST", "/pause", order)
      })
  }

  func close() async {
    for task in watching { task.cancel() }
    idling?.cancel()
    secrets.close()
    await engine.stop()
    await engine.daemon.transport.close()
    try? store.close()
  }

  func pauseSync() async {
    secrets.left()
    await engine.stop()
  }
  func resumeSync() async {
    canApprove = (try? vault.signers(keys).approval) != nil
    await engine.start()
  }

  // MARK: Presence

  /// The owner touched something, or came back. Without another touch for a while they count as away.
  func touched() async {
    idling?.cancel()
    idling = Task { [engine, clock] in
      try? await clock.sleep(for: Self.idleAfter)
      if !Task.isCancelled { await engine.set(presence: .idle) }
    }
    await engine.set(presence: .active)
  }

  /// The app is no longer in front.
  func left() async {
    secrets.left()
    idling?.cancel()
    await engine.set(presence: .idle)
  }

  public func retry() async { await engine.retry() }
  public func browse(_ url: URL) async -> Bool { await links.browse(url) }

  // MARK: Acting

  /// Another route on a live, verified link, or not at all.
  @discardableResult
  public func now(_ mutation: Mutation) async throws -> JSONValue {
    let data = try await engine.now(mutation)
    return (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .null
  }

  /// Kept on this device in one step, which also takes `typed` out of the composer it was written in, if that still
  /// holds it. Text typed after this stays. Without `from` that is the composer of the same thread.
  public func send(
    _ blocks: [MessageBlock], in thread: ThreadId, typed: UnsentText? = nil,
    from composer: ThreadId? = nil
  ) async throws {
    let body: JSONObject = ["blocks": try json(blocks)]
    guard try Daemon.bytes(body).count + Self.messageMargin <= Self.largestMessage else {
      throw WorkspaceError.messageTooLong(Self.largestMessage)
    }
    let composer = composer ?? thread
    try await store.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages", body: body, threadId: thread),
      id: UUID(), at: now().millis, emptying: typed.map { ($0, composer) })
    Task { await engine.flush() }
    if typed != nil { Task { await ownerState.putUnsent(composer) } }
  }

  /// Keeps a copy of the file, which the outbox uploads before the message that names it. Hashing and writing a large
  /// one takes a while, so it happens beside the main actor.
  @concurrent nonisolated public func attach(
    _ data: Data, name: String, mediaType: String
  ) async throws -> AttachmentBlock {
    guard data.count <= Self.largestFile else { throw WorkspaceError.tooLarge }
    let sha = sha256Hex(data)
    try store.keepOwnFile(data, as: sha)
    return AttachmentBlock(
      blob: sha, name: name, mediaType: mediaType, size: data.count, inputKind: "attached")
  }

  /// The same for a file of another app, which is not read when it is too large.
  @concurrent nonisolated public func attach(
    contentsOf url: URL, name: String, mediaType: String
  ) async throws -> AttachmentBlock {
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize
    guard size ?? 0 <= Self.largestFile else { throw WorkspaceError.tooLarge }
    // It may have grown since. What counts is what was copied.
    let kept = try store.keepOwnFile(contentsOf: url, atMost: Self.largestFile)
    guard let kept else { throw WorkspaceError.tooLarge }
    return AttachmentBlock(
      blob: kept.sha, name: name, mediaType: mediaType, size: kept.size, inputKind: "attached")
  }

  public func newThread(bot: Slug, space: Slug) async throws -> ThreadRecord {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /threads",
        body: ["bot": .string(bot), "space": .string(space)]))
    guard let thread = (Lenient.decode(answer) as ThreadAnswer?)?.thread else {
      throw DaemonError.unreadable
    }
    return thread
  }

  public func cancel(run: RunId, in thread: ThreadId) async throws {
    try await outbox.enqueue(
      Mutation(kind: .cancel, route: "POST /runs/\(run)/cancel", threadId: thread))
  }

  /// The system's own sign-in window. The app sees only the address that it comes back with.
  public func consent(_ url: URL, callbackScheme: String) async throws -> URL {
    try await links.consent(url, callbackScheme: callbackScheme)
  }

  /// The card was in front of the owner for a second.
  public func seen(_ card: CardRecord) async {
    _ = try? await engine.now(
      Mutation(kind: .seen, route: "POST /cards/\(card.id)/seen", cardId: card.id))
  }

  /// Older events of a thread. Returns whether there are more.
  public func older(_ thread: ThreadId, before seq: Int?) async throws -> Bool {
    // The engine knows whether the host has proved itself. The screen can still say so while a new greeting is on its way.
    guard await engine.isLive else { throw TransportError.hostSilent }
    return try await engine.older(thread, before: seq)
  }

  /// Bytes by their digest, from this device or from the daemon. Bytes with another digest are refused. They lie on the
  /// disk, and the system reads in what is looked at.
  @concurrent nonisolated public func blob(_ sha: Sha256) async throws -> Data {
    try await blob(sha, isUnasked: false)
  }

  /// The same for what a screen shows by itself. A large file waits for the tap of the owner: `AnswerTooLarge`.
  @concurrent nonisolated public func unaskedBlob(_ sha: Sha256) async throws -> Data {
    try await blob(sha, isUnasked: true)
  }

  private nonisolated func blob(_ sha: Sha256, isUnasked: Bool) async throws -> Data {
    if let data = store.file(sha) { return data }
    let file = try BodyFile(store.newFile())
    defer { try? FileManager.default.removeItem(at: file.url) }
    guard try await engine.fetch("/blobs/\(sha)", to: file, isUnasked: isUnasked) == sha else {
      throw WorkspaceError.wrongBytes
    }
    let data = try Data(contentsOf: file.url, options: .mappedIfSafe)
    try? store.keepSeenFile(movedFrom: file.url, as: sha)
    return data
  }

  /// Which build runs at the Mac, what is there, and how an update goes.
  public func updateStatus() async throws -> UpdateStatus { try await read("/update") }

  // MARK: What a bot can do

  public func tasks(of bot: Slug) async throws -> TaskList { try await read("/tasks/\(bot)") }
  public func task(_ name: Slug, of bot: Slug) async throws -> TaskNote {
    try await read("/tasks/\(bot)/\(name)")
  }

  private func read<T: Decodable>(_ path: String) async throws -> T {
    let data = try await engine.read(path)
    guard let answer: T = Lenient.decode(try JSONDecoder().decode(JSONValue.self, from: data))
    else { throw DaemonError.unreadable }
    return answer
  }

  // MARK: Signing

  private func gate() async throws -> ApprovalGate {
    let approval = try vault.signers(keys).approval
    canApprove = approval != nil
    guard let approval else { throw WorkspaceError.cannotApprove }
    let epoch = try await store.link().epoch
    return ApprovalGate(
      signer: approval, deviceId: deviceId, epoch: epoch, rider: try? await rider(epoch), now: now)
  }

  /// The first signature after the pairing also sets up the vault, so that the owner is asked once.
  private func rider(_ epoch: Int) async throws -> ApprovalGate.Rider? {
    guard setsUpVault, link.isLive, secrets.content.isRead, !secrets.content.isSetUp
    else { return nil }
    let body = try fill(await setUp(OwnerKey()), epoch: epoch)
    return ApprovalGate.Rider(body, words: "This also sets up your vault.") {
      [weak self] signed in
      Task { @MainActor [weak self] in try? await self?.sendSetUp(signed) }
    }
  }

  /// Whether what the sheet shows is still what is asked. The face takes a while, and an answer from another device can
  /// come first. Then the signature goes nowhere.
  public typealias StillAsked = @MainActor () async throws -> Bool

  /// Screens know no error of the key vault, so its two that matter get a name here.
  private func signing<T>(
    ifStill isAsked: StillAsked, _ sign: (ApprovalGate) async throws -> T
  ) async throws -> T {
    try await asking {
      let signed = try await sign(gate())
      guard try await isAsked() else { throw WorkspaceError.askedNoLonger }
      return signed
    }
  }

  private func asking<T>(_ work: () async throws -> T) async throws -> T {
    isAskingOwner = true
    defer { isAskingOwner = false }
    do { return try await work() } catch KeyVaultError.cancelled {
      throw WorkspaceError.notSigned
    } catch KeyVaultError.approvalKeyDead {
      canApprove = false
      throw WorkspaceError.cannotApprove
    }
  }

  // MARK: The vault

  /// The private half goes with the wraps alone: for this device, and for the recovery key when the Mac has one. It is in
  /// memory for as long as the caller holds the key.
  private func setUp(_ owner: OwnerKey) async throws -> OwnerBody {
    var wraps = [try owner.letIn(deviceId, try vaultPub())]
    if let paper = try? await secrets.heard().said.recoveryPub {
      wraps.append(try owner.letIn(VaultDesk.paperName, paper))
    }
    return .vaultSetup(
      OwnerVaultSetup(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", ownerPub: owner.pub, wraps: wraps))
  }
  /// What the owner's key is wrapped for on this device.
  func vaultPub() throws -> String { try vault.vaultKey(keys) }

  /// This device wants to be let into the vault. Its device key says so, without a face.
  func question(_ vaultPub: String) async throws -> VaultWord {
    let ask = VaultAsk(
      deviceId: deviceId, vaultPub: vaultPub, epoch: try await store.link().epoch)
    let body = try canonicalJson(ask)
    return VaultWord(
      body: body, signature: try vault.signers(keys).device.sign(Data(body.utf8)))
  }

  private func sendSetUp(_ signed: OwnerSigned) async throws {
    try await now(
      Mutation(kind: .other, route: "POST /vault/setup", body: ["authority": try json(signed)]))
    secrets.refresh()
  }

  /// Makes the owner's key, signs its set-up and answers with both, for the item that is wanted at once.
  func setUpVault(reason: String) async throws -> (OwnerKey, any OwnerGesture) {
    guard setsUpVault else { throw VaultProblem.notYet }
    guard link.isLive, secrets.content.isRead else { throw VaultProblem.needsLink }
    let owner = OwnerKey()
    let body = try await setUp(owner)
    let gesture = try await gesture(.openAndSign, reason: reason)
    try await sendSetUp(sign(body, with: gesture))
    return (owner, gesture)
  }

  /// The face or the finger, once.
  func gesture(_ use: GestureUse, reason: String) async throws -> any OwnerGesture {
    try await asking {
      do {
        _ = try vault.vaultKey(keys)
        return try await vault.ask(keys, for: use, reason: reason)
      } catch KeyVaultError.noKeys { throw VaultProblem.cannotOpen }
    }
  }

  func sign(_ body: OwnerBody, with gesture: any OwnerGesture) async throws -> OwnerSigned {
    let gate = try await gate()
    return try gate.sign(try fill(body, epoch: await store.link().epoch), with: gesture)
  }

  func sign(_ body: OwnerBody, reason: String) async throws -> OwnerSigned {
    let filled = try fill(body, epoch: await store.link().epoch)
    return try await asking { try await gate().sign(filled, reason: reason) }
  }

  /// One Face ID for the decision and the grant shown with it. The signed answer then waits in the outbox like any
  /// other and is never signed again.
  public func decide(
    _ approval: VerifiedApproval, _ decision: ApprovalDecision, covering: Set<GrantSwitch> = [],
    despite: Bool = false, reason: String, thread: ThreadId?, card: CardId?,
    ifStill isAsked: StillAsked = { true }
  ) async throws {
    let signed = try await signing(ifStill: isAsked) {
      try await $0.decide(
        approval, decision, covering: covering, despite: despite, reason: reason)
    }
    var body: JSONObject = [
      "decision": .string(decision.rawValue), "authority": try json(signed.authority),
    ]
    if let grant = signed.grant { body["grant"] = try json(grant) }
    try await outbox.enqueue(
      Mutation(
        kind: .decision, route: "POST /actions/\(approval.actionId)/decision", body: body,
        expiresAt: approval.expiresAt.millis, threadId: thread, cardId: card))
  }

  /// Needs no Face ID and works without a connection.
  public func deny(_ action: ActionId, expiresAt: Millis?, thread: ThreadId?, card: CardId?)
    async throws
  {
    try await outbox.enqueue(
      Mutation(
        kind: .denial, route: "POST /actions/\(action)/decision",
        body: ["decision": .string("deny")], expiresAt: expiresAt, threadId: thread, cardId: card))
  }

  public func renew(
    _ card: CardRecord, reason: String, ifStill isAsked: StillAsked = { true }
  ) async throws {
    guard case .grantRenewal(let body) = card.body, card.createdBy == .engine else {
      throw VerifyError.wrongCreator
    }
    let grants = try await signing(ifStill: isAsked) {
      try await $0.renew(body.grants.map(\.body), reason: reason)
    }
    try await now(
      Mutation(kind: .other, route: "POST /policy/confirm", body: ["grants": try json(grants)]))
  }

  /// Puts a change of the rules away. It leaves the rules as they are, so the device alone is enough.
  public func decline(change id: ProposalId) async throws {
    try await now(Mutation(kind: .other, route: "POST /policy/pending/\(id)/decline"))
  }

  /// Signs an owner's request and sends it to the one route that takes its kind. False: it was taken, and counts only as
  /// soon as Xinu Host answers.
  @discardableResult
  public func submit(
    _ body: OwnerBody, reason: String, ifStill isAsked: StillAsked = { true }
  ) async throws -> Bool {
    let epoch = try await store.link().epoch
    let filled = try fill(body, epoch: epoch)
    let route = try Self.route(of: filled)
    let signed = try await signing(ifStill: isAsked) {
      try await $0.sign(filled, reason: reason)
    }
    var fields = route.body
    fields["authority"] = try json(signed)
    do {
      let answer = try await now(Mutation(kind: .other, route: route.path, body: fields))
      guard case .object(let said) = answer else { return true }
      return said["countsLater"] != .bool(true)
    } catch DaemonError.refused(let body) where body.countsLater { return false }
  }

  /// Who signs, when and in which epoch is set at the moment of signing.
  private func fill(_ body: OwnerBody, epoch: Int) throws -> OwnerBody {
    guard case .object(var fields) = try json(body) else { throw DaemonError.unreadable }
    fields["deviceId"] = .string(deviceId)
    fields["nonce"] = .string(Wire.nonce())
    fields["epoch"] = .integer(Int64(epoch))
    fields["expiresAt"] = .integer(Int64(now().addingTimeInterval(300).millis))
    guard let filled: OwnerBody = Lenient.decode(.object(fields)) else {
      throw DaemonError.unreadable
    }
    return filled
  }

  static func route(of body: OwnerBody) throws -> (path: String, body: JSONObject) {
    switch body {
    case .policy, .folder: ("POST /policy/confirm", [:])
    case .limit: ("POST /limits/raise", [:])
    case .automation: ("POST /automations/enable", [:])
    case .resume: ("POST /resume", [:])
    case .houseRemove: ("POST /house/remove", [:])
    case .houseNoHeat(let thing): ("POST /house/parts/\(thing.part)/no-heat", [:])
    case .purge(let purge):
      ("POST /memory/purge", ["refs": .array(purge.refs.map(JSONValue.string))])
    case .resolve(let resolve): ("POST /actions/\(resolve.actionId)/resolve", [:])
    case .proposal(let proposal):
      (
        "POST /proposals/\(proposal.proposalId)/resolve",
        ["decision": .string("accept"), "confirmReplace": .bool(proposal.confirmReplace)]
      )
    case .vaultSetup: ("POST /vault/setup", [:])
    case .vaultChoice(let choice): ("POST /vault/items/\(choice.item)/choice", [:])
    case .vaultDevice: ("POST /vault/device", [:])
    case .vaultRekey: ("POST /vault/rekey", [:])
    // Lane L35a sends it, with the tag and the proof of the scanned offer.
    case .device: throw GateError.notOffered
    case .release: ("POST /update/start", [:])
    case .rollback: ("POST /update/back", [:])
    }
  }

  /// Freezes a draft as the owner sees it and checks what came back (rule 24).
  public func prepare(draft: DraftId, rev: Int, text: String, target: SendTarget) async throws
    -> (approval: VerifiedApproval, differences: [DraftDifference])
  {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /drafts/\(draft)/prepare",
        body: [
          "rev": .integer(Int64(rev)), "text": .string(text), "target": try json(target),
        ]))
    guard let prepared: PrepareAnswer = Lenient.decode(answer) else {
      throw DaemonError.unreadable
    }
    return try verify(prepared: prepared, text: text, target: target)
  }

  public func json(_ value: some Encodable) throws -> JSONValue {
    try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(value))
  }
}

/// The secret by which this device will know its daemon after a restore. The daemon takes one, once.
private actor Secret {
  private let vault: any KeyVault
  private let keys: KeyRef
  private let given: @Sendable () async -> Void
  private var isGiven = false

  init(vault: any KeyVault, keys: KeyRef, given: @escaping @Sendable () async -> Void) {
    self.vault = vault
    self.keys = keys
    self.given = given
  }

  /// A daemon that does not take it yet is asked again at the next connection.
  func give(to engine: SyncEngine) async {
    guard !isGiven, let secret = try? vault.continuitySecret(keys),
      await engine.give(secret: base64url(secret))
    else { return }
    isGiven = true
    await given()
  }
}
