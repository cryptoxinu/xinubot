import Foundation
import Installations
import Synchronization
import XinuProtocol
import XinuSigning

/// The operations of one namespace. The lane that owns it registers one.
public protocol NamespaceHandling: Sendable {
  func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue
  /// The channel has ended, and with it whatever was held for the daemon at its other end.
  func ended()
}
extension NamespaceHandling {
  public func ended() {}
}

/// Everything the helper is made of. The app makes one; each channel gets a session of it.
public final class HelperService: Sendable {
  public struct Parts: Sendable {
    public var state: StateBox
    public var secrets: Secrets
    public var mac: any MacFacts
    public var sleep: any SleepBlocking
    public var notices: any Notifying
    public var prompts: any OwnerPrompts
    public var permissions: any Permissions
    public var clock: any HostClock
    public var appVersion: String
    /// The last posture, and the dates only this Mac can read. Neither may show a prompt.
    public var posture: @Sendable () -> [PostureCheck]
    public var dates: @Sendable () -> [DateRow]
    public var wantsEnclave: Bool
    public var handlers: [String: any NamespaceHandling]
    /// Nil in a build that cannot be updated from elsewhere.
    public var updates: UpdateDesk?
    public var files: OwnerFiles
    public var search: FileSearch
    /// The link of this Mac: who may call, and what a code says of the way here.
    public var admit: @Sendable (LinkAdmitParams) async -> Void
    public var place: @Sendable () throws -> LinkPlace?
    /// Calls a new Mac there, and says where that one finds this Mac. Nil when nobody answers.
    public var dial: @Sendable (OfferedLink) async throws -> LinkPlace?
    public var signer: (any HostSigning)?
    /// The network this Mac stands in, none, or that nobody can tell yet.
    public var network: @Sendable () async -> NetworkSeen
    /// How the Mac is set and fed. Reading them changes nothing.
    public var readiness: @Sendable () async -> ReadinessResult
    public var power: any PowerReading
    /// Nil in a build that sends no texts.
    public var texts: TextProof?
    /// Whose computer this is.
    public var installation: ThisInstallation

    public init(
      state: StateBox, secrets: Secrets, mac: any MacFacts, sleep: any SleepBlocking,
      notices: any Notifying, prompts: any OwnerPrompts, permissions: any Permissions,
      clock: any HostClock, appVersion: String, posture: @escaping @Sendable () -> [PostureCheck],
      dates: @escaping @Sendable () -> [DateRow], wantsEnclave: Bool,
      handlers: [String: any NamespaceHandling] = [:], files: OwnerFiles = OwnerFiles(),
      search: FileSearch = FileSearch(),
      updates: UpdateDesk? = nil,
      admit: @escaping @Sendable (LinkAdmitParams) async -> Void = { _ in },
      place: @escaping @Sendable () throws -> LinkPlace? = { nil },
      dial: @escaping @Sendable (OfferedLink) async throws -> LinkPlace? = { _ in nil },
      signer: (any HostSigning)? = nil,
      network: @escaping @Sendable () async -> NetworkSeen = { NetworkSeen() },
      readiness: @escaping @Sendable () async -> ReadinessResult = { .unread },
      power: any PowerReading = UnreadPower(), texts: TextProof? = nil,
      installation: ThisInstallation = ThisInstallation()
    ) {
      self.state = state
      self.secrets = secrets
      self.mac = mac
      self.sleep = sleep
      self.notices = notices
      self.prompts = prompts
      self.permissions = permissions
      self.clock = clock
      self.appVersion = appVersion
      self.posture = posture
      self.dates = dates
      self.wantsEnclave = wantsEnclave
      self.handlers = handlers
      self.updates = updates
      self.files = files
      self.search = search
      self.admit = admit
      self.place = place
      self.dial = dial
      self.signer = signer
      self.network = network
      self.readiness = readiness
      self.power = power
      self.texts = texts
      self.installation = installation
    }
  }

  /// How long the daemon has to say its epoch before a signed action.
  static let epochPatience: Double = 5

  let parts: Parts
  /// The epoch that the daemon which runs now has named. Nil before that.
  private let namedEpoch = Mutex<Int?>(nil)
  public var secrets: Secrets { parts.secrets }
  public var chosenFolders: ChosenFolders { ChosenFolders(state: parts.state) }
  public var mac: any MacFacts { parts.mac }
  public var installation: ThisInstallation { parts.installation }
  public var appVersion: String { parts.appVersion }
  public let switches: Switches
  public let pairing: PairingDesk
  public let offers: OfferDesk
  public let enrolment: Enrolment
  let offered = OfferedWays()
  public let policy: PolicyRules

  public init(_ given: Parts) {
    let mac = given.mac
    let isLocked: @Sendable () -> Bool = { mac.session().locked }
    var parts = given
    parts.prompts = UnlockedPrompts(inner: given.prompts, clock: given.clock, isLocked: isLocked)
    self.parts = parts
    switches = Switches(
      state: parts.state, permissions: parts.permissions, prompts: parts.prompts, texts: parts.texts
    )
    enrolment = Enrolment(state: parts.state)
    policy = PolicyRules(state: parts.state)
    pairing = PairingDesk(
      state: parts.state, secrets: parts.secrets, prompts: parts.prompts, clock: parts.clock,
      wantsEnclave: parts.wantsEnclave, place: parts.place, signer: parts.signer,
      isLocked: isLocked)
    offers = OfferDesk(
      state: parts.state, secrets: parts.secrets, prompts: parts.prompts, clock: parts.clock,
      isLocked: isLocked, place: parts.place)
  }

  /// What the daemon says its epoch is. It changes the one that is stored here only after a way back to earlier data that
  /// the owner has signed, and then once.
  public func noteEpoch(_ epoch: Int?) {
    namedEpoch.withLock { $0 = epoch }
    guard let epoch, parts.state.now.returnsUntil != nil else { return }
    let now = parts.clock.millis()
    // When it cannot be stored the daemon stays foreign, and the next answer tries again.
    try? parts.state.change { $0.takeReturn(epoch, now: now) }
  }

  /// The daemon has named another epoch than the one this Mac holds, and Health says so. Before the first pairing this Mac
  /// holds none, which is no fault, but no signed action runs then either.
  public var isEpochForeign: Bool {
    guard let named = namedEpoch.withLock({ $0 }), let own = parts.state.now.epoch else {
      return false
    }
    return named != own
  }

  /// Throws `stale_epoch` unless both have one and it is the same. A daemon that was not asked yet is asked now.
  func needEpoch(_ daemon: any DaemonCalling) async throws {
    if namedEpoch.withLock({ $0 }) == nil {
      let status: DaemonStatus = try await within(seconds: Self.epochPatience, parts.clock) {
        try await daemon.call(.daemonStatus, Nothing())
      }
      noteEpoch(status.epoch)
    }
    guard let own = parts.state.now.epoch, namedEpoch.withLock({ $0 }) == own else {
      throw AuthorityVerifier.stale
    }
  }

  /// Serves a channel to its end, and says why it ended.
  /// `greeted` is called once the daemon has said which version it speaks; from then on it can be asked.
  public func serve(
    _ channel: LineChannel, greeted: @escaping @Sendable (RpcPeer) -> Void = { _ in }
  ) async -> LineChannel.End {
    let session = HelperSession(self, greeted)
    let peer = RpcPeer(channel: channel, clock: parts.clock) { method, params in
      try await session.answer(method, params)
    }
    session.meet(peer)
    noteEpoch(nil)
    let end = await peer.run()
    session.end()
    for handler in parts.handlers.values { handler.ended() }
    parts.installation.letGo()
    noteEpoch(nil)
    await pairing.lost(peer)
    await offers.lost(peer)
    return end
  }
}

/// One channel: what it was greeted with, and what it holds.
final class HelperSession: Sendable {
  private struct Now {
    var greeted = false
    var peer: RpcPeer?
    /// Ended with the channel, so that no window stays open for a daemon that is gone.
    var asking: [UUID: Task<Bool, any Error>] = [:]
    /// Tells the daemon of each change of the power, for as long as the channel is open.
    var feeding: Task<Void, Never>?
  }

  private let service: HelperService
  private let awake: KeepAwake
  private let greeted: @Sendable (RpcPeer) -> Void
  private let now = Mutex(Now())

  init(_ service: HelperService, _ greeted: @escaping @Sendable (RpcPeer) -> Void) {
    self.service = service
    self.greeted = greeted
    awake = KeepAwake(service.parts.sleep)
  }

  func meet(_ peer: RpcPeer) { now.withLock { $0.peer = peer } }

  func end() {
    awake.end()
    let (asking, feeding) = now.withLock { now in
      now.peer = nil
      return (now.asking.values, now.feeding)
    }
    for one in asking { one.cancel() }
    feeding?.cancel()
  }

  /// The parameters were checked against the schema before this.
  func answer(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    if method == .systemHealth { return try greet(params) }
    guard now.withLock({ $0.greeted }) else {
      throw HelperFailure(.conflict, "the first call is system.health")
    }
    let name = method.rawValue
    // Before any switch or permission is looked at: macOS gives some of them to an app for every account at once (R-250).
    if service.installation.isHosted, HostedProfile.refuses(name) {
      throw HelperFailure(.unsupported, "\(name) is not there on the computer of another person")
    }
    let namespace = String(name[..<(name.lastIndex(of: ".") ?? name.endIndex)])
    if namespace == "system" { return try await system(method, params) }
    // No switch turns off the way back.
    if namespace == "system.update" {
      guard let desk = service.parts.updates else { throw PlaceFault.updaterMissing.failure }
      return try await desk.answer(method, params)
    }
    // The vault takes in what the owner gives from the first start, and so does the stage of a sign-in; the media tool reads
    // nothing but files that the daemon has already, and the work on files only what the daemon has put into the folder of
    // a job, so there is no right that the owner could withhold. The house has its own yes: which home it is.
    // So has a program for one device at home: the owner signs its connector. A bot's Mac is made and deleted at this Mac
    // alone, and until then `vm` starts nothing.
    // Ending an order writes only to the local ledger, even with Messages off.
    guard
      method == .appleMessagesEndOrder
        || ["cred", "docs", "house", "media", "near", "vault", "vm"].contains(namespace)
        || service.switches.isOn(namespace)
    else {
      throw switchedOff(namespace)
    }
    if namespace == "cred", hasCriticalFault() {
      throw HelperFailure(.policyBlocked, "a protection of this Mac is off")
    }
    if HelperSchema.shared.isSigned(method) {
      guard let peer = now.withLock({ $0.peer }) else {
        throw HelperFailure(.toolFailed, "the channel has ended")
      }
      try await service.needEpoch(peer)
    }
    guard let handler = service.parts.handlers[namespace] else {
      // Nothing runs that would have to end, and the daemon asks for this without knowing which build this is.
      if method == .nearStop { return .object(["ok": .bool(true)]) }
      throw HelperFailure(.unsupported, "\(name) is not in this build")
    }
    if method == .appleMessagesSendOrdered, let desk = handler as? TextDesk {
      guard let peer = now.withLock({ $0.peer }) else {
        throw HelperFailure(.policyBlocked, "the order cannot be checked")
      }
      return try await desk.sendOrdered(params) { check in
        let status: TextWorkStatus = try await peer.call(.daemonTextOrder, check)
        return status.active
      }
    }
    return try await handler.handle(method, params)
  }

  private func hasCriticalFault() -> Bool {
    service.parts.posture().contains { $0.critical && $0.state == .fault }
  }

  private func greet(_ params: JSONValue) throws -> JSONValue {
    guard try fromJSON(HealthParams.self, params).schemaVersion == protocolVersion else {
      throw HelperFailure(
        .unsupported, "Xinu Host and the daemon are of different versions", endsChannel: true)
    }
    let first = now.withLock { now in
      defer { now.greeted = true }
      return now.greeted ? nil : now.peer
    }
    if let first {
      greeted(first)
      tellPower(first)
    }
    let parts = service.parts
    return try jsonValue(
      HealthResult(
        schemaVersion: protocolVersion, appVersion: parts.appVersion,
        macosBuild: parts.mac.macosBuild(), bootTime: parts.mac.bootTime(),
        epoch: parts.state.now.epoch ?? 0, namespaces: service.switches.rows(),
        posture: parts.posture(), dates: parts.dates(),
        loadPerCore: .number(parts.mac.loadPerCore()), freeDiskBytes: parts.mac.freeDiskBytes(),
        freeOutsideBytes: parts.mac.freeOutsideBytes(), diskBytes: parts.mac.diskBytes(),
        volume: parts.mac.volume(), memory: parts.mac.memory()))
  }

  private func tellPower(_ peer: RpcPeer) {
    let power = service.parts.power
    let feeding = Task {
      for await state in power.changes() {
        // One that is lost is made good by the next, and by the look of the daemon at each start and each hour.
        let _: Done? = try? await peer.call(.daemonPowerChanged, state)
      }
    }
    let isOver = now.withLock { now in
      now.feeding = feeding
      return now.peer == nil
    }
    if isOver { feeding.cancel() }
  }

  private func system(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    let parts = service.parts
    switch method {
    case .systemSessionState: return try jsonValue(parts.mac.session())
    case .systemFilePlace:
      let p = try fromJSON(FilePlaceParams.self, params)
      return try jsonValue(try await parts.files.answer { try $0.place(p.path) })
    case .systemFileFind:
      return try jsonValue(try await parts.search.answer(fromJSON(FileFindParams.self, params)))
    case .systemFilePublish:
      let p = try fromJSON(FilePublishParams.self, params)
      try await parts.files.answer { try $0.publish(p) }
      return .object(["ok": .bool(true)])
    case .systemKeepAwake:
      let p = try fromJSON(KeepAwakeParams.self, params)
      return .object([
        "active": .bool(awake.set(p.on, reason: p.reason.rawValue, seconds: p.ttlSeconds))
      ])
    case .systemNotify:
      let p = try fromJSON(NotifyParams.self, params)
      return .object([
        "shown": .bool(
          await parts.notices.show(title: noticeTitle(p.code), text: plainText(p.text)))
      ])
    case .systemSecretGet:
      return .object(["value": .string(try parts.secrets.get(params.fields["name"]?.text ?? ""))])
    case .systemSecretPut:
      let (name, value) = (params.fields["name"]?.text ?? "", params.fields["value"] ?? .null)
      let by = params.fields["by"]?.text
      // Nobody types it at this Mac, so it comes from a device of the owner (R-251).
      if parts.installation.isHosted, by == nil, SecretName(name) == .backup {
        try parts.secrets.keepBackupKey(try KeyBundle(sent: value))
      } else if parts.installation.isHosted, by == nil, SecretName(name) == .incoming {
        try parts.secrets.keepIncomingKey(try KeyBundle(sent: value))
      } else if parts.installation.isHosted, by != nil, SecretName(name) == .incoming {
        // It waits nowhere, as only the copy that is open now can use it. On `conflict` the daemon tells the person to say
        // first that this device is theirs; any other code would only tell them that the key was not stored.
        throw HelperFailure(
          .conflict, "the key of a copy is taken only from a device that is surely the owner's",
          details: ["reason": .string("not_yours_yet")])
      } else if let by {
        try parts.secrets.putAside(name, value, by: by)
      } else {
        try parts.secrets.put(name, value)
      }
      return .object(["stored": .bool(by == nil)])
    case .systemSecretStore:
      try parts.secrets.store(
        params.fields["name"]?.text ?? "", params.fields["value"]?.text ?? "")
      return .object(["stored": .bool(true)])
    case .systemSecretDelete:
      try parts.secrets.delete(params.fields["name"]?.text ?? "")
      return .object(["deleted": .bool(true)])
    case .systemLocalAuth:
      let p = try fromJSON(LocalAuthParams.self, params)
      return .object(["ok": .bool(try await ask(p.purpose))])
    case .systemPairingCancel:
      let id = try fromJSON(PairingCancelParams.self, params).pairingId
      await service.pairing.cancelled(id)
      await service.offers.cancelled(id)
      return .object(["ok": .bool(true)])
    case .systemDeviceVouched:
      let id = try fromJSON(DeviceVouchedParams.self, params).deviceId
      // First, so that a stop in between has it done again: the daemon says it at each start.
      try parts.secrets.releaseAside(of: id)
      try service.enrolment.deviceVouched(id)
      return .object(["ok": .bool(true)])
    case .systemDeviceRevoked:
      let p = try fromJSON(DeviceRevokedParams.self, params)
      try service.enrolment.deviceRevoked(p.deviceId, keyIds: p.keyIds)
      try parts.secrets.dropAside(of: p.deviceId)
      return .object(["removed": .bool(true)])
    case .systemLinkAdmit:
      await parts.admit(try fromJSON(LinkAdmitParams.self, params))
      return .object(["ok": .bool(true)])
    case .systemReadiness: return try jsonValue(await parts.readiness())
    case .systemPower: return try jsonValue(parts.power.now())
    case .systemHouseTrust:
      let request = try fromJSON(HouseTrustRequest.self, params)
      let state = parts.state.now
      guard let device = state.devices[request.deviceId], device.kind == "node", !device.revoked,
        let signer = parts.signer, UUID(uuidString: request.challenge) != nil
      else { throw HelperFailure(.policyBlocked, "This Mac is not paired as a helper.") }
      struct Trust: Encodable {
        let kind = "house-trust-v1"
        let deviceId: String
        let challenge: String
        let network: Data
        let approvals: HouseApprovals
      }
      let trust = Trust(
        deviceId: request.deviceId, challenge: request.challenge,
        network: try parts.secrets.networkKey(), approvals: HouseApprovals(state))
      let body = String(decoding: try JSONEncoder().encode(trust), as: UTF8.self)
      return try jsonValue(
        HouseTrustAnswer(
          body: body, signature: try signer.sign(body),
          hostPub: base64url(try signer.publicKey().x963Representation)))
    case .systemNetworkMark: return try jsonValue(await parts.network())
    case .systemAlarmDevices:
      let list = try fromJSON(AlarmDevicesParams.self, params).devices
      try parts.state.change { $0.alarmDevices = list }
      return .object(["ok": .bool(true)])
    case .systemLinkDial:
      let p = try fromJSON(DeviceEnrolParams.self, params)
      try mayEnrol(p)
      // Kept only once the Mac has answered: a device that is stored and then taken back counts as revoked for good.
      try service.enrolment.check(p)
      guard let to = service.offered.take(p.offer, now: parts.clock.millis()) else {
        return .object([:])
      }
      return try jsonValue(LinkDialed(link: try await parts.dial(to)))
    case .systemKeyRetired:
      let p = try fromJSON(KeyRetiredParams.self, params)
      try service.enrolment.keyRetired(p.keyId, activates: p.activates)
      return .object(["retired": .bool(true)])
    case .systemGrantRevoked:
      try service.enrolment.grantRevoked(try fromJSON(GrantRevokedParams.self, params).grantId)
      return .object(["recorded": .bool(true)])
    case .systemDeviceEnrol:
      let p = try fromJSON(DeviceEnrolParams.self, params)
      try mayEnrol(p)
      try service.enrolment.enrol(p)
      return .object(["stored": .bool(true)])
    case .systemPolicyKnown: return try jsonValue(service.policy.known)
    case .systemPolicySeen:
      let rule = try fromJSON(PolicyRule.self, params)
      return try jsonValue(
        PolicyVerdict(verdict: try service.policy.seen(rule, now: parts.clock.now())))
    case .systemPolicyClosed:
      let closed = try fromJSON(PolicyClosed.self, params)
      return try jsonValue(
        PolicyVerdict(verdict: try service.policy.closed(closed, now: parts.clock.now())))
    case .systemPolicyTold:
      let told = try fromJSON(PolicyTold.self, params).told
      let verdicts = try service.policy.told(told, now: parts.clock.now())
      return try jsonValue(PolicyVerdicts(verdicts: verdicts.map { PolicyVerdict(verdict: $0) }))
    case .systemRecord:
      return try jsonValue(RecordAnswer(record: parts.installation.seen(version: parts.appVersion)))
    case .systemLevel:
      let level = parts.installation.level(parts.clock.millis())
      return try jsonValue(LevelAnswer(level: .init(rawValue: level.rawValue)))
    case .systemOperatorActs:
      let after = try fromJSON(OperatorActsAsked.self, params).after
      return try jsonValue(OperatorActs(acts: parts.installation.acts(after: after)))
    case .systemHeavyLock:
      let on = try fromJSON(HeavyAsked.self, params).on
      return try jsonValue(HeavyAnswer(state: parts.installation.heavy(on)))
    case .systemInstallationReport:
      parts.installation.report(
        try fromJSON(InstallationReport.self, params), at: parts.clock.millis())
      return .object(["ok": .bool(true)])
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  private func mayEnrol(_ p: DeviceEnrolParams) throws {
    guard service.installation.isHosted,
      HostedProfile.refuses(
        deviceKind: p.offer.kind.rawValue, hostInstalled: p.offer.hostInstalled,
        hasApprovalKey: p.offer.approvePub != nil)
    else { return }
    throw HelperFailure(
      .unsupported, "this device cannot be added on the computer of another person")
  }

  /// A window that ends when the channel does.
  private func ask(_ purpose: LocalAuthPurpose) async throws -> Bool {
    let service = service
    guard let peer = now.withLock({ $0.peer }) else {
      throw HelperFailure(.toolFailed, "the channel has ended")
    }
    let work: @Sendable () async throws -> Bool
    switch purpose {
    case .pair(let p): work = { try await service.pairing.confirm(p, peer) }
    case .resume: work = { try await service.confirm(.resume) }
    case .start: work = { try await service.confirm(.start) }
    case .restore, .backupKeep, .unknown:
      throw HelperFailure(.unsupported, "this question is not in this build")
    }
    let id = UUID()
    let task = Task(operation: work)
    let open = now.withLock { now in
      if now.peer != nil { now.asking[id] = task }
      return now.peer != nil
    }
    if !open { task.cancel() }
    defer { now.withLock { now in _ = now.asking.removeValue(forKey: id) } }
    return try await task.value
  }
}

extension HelperService {
  /// The one date that nobody can read for the owner.
  public var membershipEnd: Date? {
    parts.state.now.membershipEnds.map { Date(timeIntervalSince1970: Double($0) / 1000) }
  }
  public func setMembershipEnd(_ date: Date) throws {
    try parts.state.change { $0.membershipEnds = date.millis }
  }

  public var lossPagePrinted: Date? {
    parts.state.now.lossPagePrinted.map { Date(timeIntervalSince1970: Double($0) / 1000) }
  }
  public func lossPageWasPrinted(_ date: Date) throws {
    try parts.state.change { $0.lossPagePrinted = date.millis }
  }

  /// Keeps the list the owner was shown, not what the Mac says by the time of the answer.
  public func confirmAdministrators(_ names: Set<String>) async throws -> Bool {
    guard try await confirm(.administrators(names)) else { return false }
    try parts.state.change { $0.administrators = names }
    return true
  }

  /// Asks for local authentication, for as long as the daemon would wait.
  public func confirm(_ question: OwnerQuestion) async throws -> Bool {
    let parts = parts
    let locked = HelperFailure(.hostLocked, "the Mac is locked")
    guard !parts.mac.session().locked else { throw locked }
    let yes = try await within(seconds: PairingDesk.patience, parts.clock) {
      try await parts.prompts.confirm(question)
    }
    guard !yes || !parts.mac.session().locked else { throw locked }
    return yes
  }
}
