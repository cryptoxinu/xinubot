import Foundation
import Observation
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuVaultBox
import XinuVerify

/// Whether the app sets up the vault. Before that the Mac can open every item; after it only this device's face can, and
/// a new face or a lost phone would close them all for good, unless the recovery key opens them too (L81b). So no vault
/// begins without one, here and in the daemon. On since 2027-01-01 by the owner's decision. Still owed: the rehearsal
/// (docs/operations/vault-rehearsal.md). No setting of the owner turns it.
public enum VaultSetUp {
  public static let isOn = true
}

public enum VaultProblem: Error, Equatable {
  /// Nobody has set up the vault, and this build does not do it.
  case notYet
  /// The Mac has no recovery key yet, and without one no vault begins.
  case noRecoveryKey
  /// This device holds no key of the vault: it cannot approve, or another device has not let it in yet.
  case cannotOpen
  /// Nothing opens it any more: no device, and no recovery key.
  case closed
  /// The Mac is still closing this item for the owner, or Xinu Host does not answer.
  case notReady
  case needsLink
  /// The item changed since the screen drew it.
  case changed
  /// An update is under way at the Mac, and the vault's key changes only once that has settled.
  case updateFirst
  /// What came does not open, or is another item than the one that was asked for.
  case broken
  /// The item is sealed as something else than the list says: another kind, space or field (VK-15).
  case another
  /// This device was paired before the Mac had a key of its own to sign with, so it cannot know whom to let in.
  case unproven
  /// What came is not signed by the Mac that this device was paired with.
  case notTheMac
  /// It was called this when it was sealed. The owner looks at that name before they sign for it.
  case renamed(String)
}

/// What the owner wants bots to be allowed with an item.
public struct VaultWish: Sendable, Equatable {
  public var choice: VaultChoice
  public var places: [VaultPlace]
  public var everyBot: Bool
  public var bots: [Slug]
  public var limit: CardLimit?

  public init(
    choice: VaultChoice, places: [VaultPlace] = [], everyBot: Bool = true, bots: [Slug] = [],
    limit: CardLimit? = nil
  ) {
    self.choice = choice
    self.places = places
    self.everyBot = everyBot
    self.bots = bots
    self.limit = limit
  }

  public init(of item: VaultItem) {
    self.init(
      choice: item.choice, places: item.places, everyBot: item.everyBot, bots: item.bots,
      limit: item.limit)
  }

  /// Lets bots do more than this item does now, so the owner signs it. The Mac decides that again for itself.
  public func isWider(than item: VaultItem) -> Bool {
    let now = VaultWish(of: item)
    if choice.rank != now.choice.rank { return choice.rank > now.choice.rank }
    guard choice == .always else { return false }
    return !places.allSatisfy(now.places.contains)
      || !now.everyBot && (everyBot || !bots.allSatisfy(now.bots.contains))
      || !(limit.isWithin(now.limit))
  }
}

extension VaultChoice {
  fileprivate var rank: Int {
    switch self {
    case .always: 2
    case .ask: 1
    case .never, .unknown: 0
    }
  }
}

extension CardLimit? {
  fileprivate func isWithin(_ other: CardLimit?) -> Bool {
    guard let other else { return true }
    guard let self, self.currency == other.currency else { return false }
    func holds(_ new: Int?, _ old: Int?) -> Bool { old.map { (new ?? .max) <= $0 } ?? true }
    let isInTheShops = other.shops.map { old in
      self.shops.map { Set($0).isSubset(of: old) } ?? false
    }
    return holds(self.perPurchase, other.perPurchase) && holds(self.perMonth, other.perMonth)
      && isInTheShops ?? true
  }
}

/// What became of something that was typed in. It is saved in any case.
public struct VaultTypedIn: Sendable, Equatable {
  /// Nil: this device does not show it.
  public let chip: VaultChip?
  /// No other device of the owner shows it either, until they say so with one signature.
  public let isUnseen: Bool
}

/// An item that is removed, and the older backups that hold it for some days more.
public struct StillInBackups: Sendable, Equatable {
  public let title: String
  public let backups: VaultInBackups
  public init(title: String, backups: VaultInBackups) {
    (self.title, self.backups) = (title, backups)
  }
}

/// The value of an item on the owner's screen. The bytes are overwritten when nobody shows them any more.
public struct ShownItem: Sendable, Identifiable {
  public let id: ItemId
  public let fields: [VaultFieldBytes]
  /// From then on it is gone from the screen.
  public let until: Date
  public let seconds: Int
  /// The sheet that asked for it shows it, and nothing is laid over the app.
  public var isInPlace = false
  /// Set when this is not the present value, which only the Mac has.
  public var earlier: Earlier?

  public struct Earlier: Sendable, Equatable {
    /// When this one came into the vault, as far as it is known.
    public let since: Date?
    public init(since: Date?) { self.since = since }
  }

  public func text(_ name: String) -> String? {
    fields.first { $0.name == name }.flatMap { try? $0.value.text() }
  }
}

/// The vault for the screens: the list from the mirror, one value for a short while after Face ID, and the choice. No
/// value goes from here into the store, the outbox, an unsent text or a log.
@MainActor @Observable
public final class VaultDesk {
  /// So long a value stays, and what the owner can set instead.
  public nonisolated static let usualTime = 60
  public nonisolated static let times = [15, 30, 60, 120]
  /// So much of an open field the daemon puts into the list, less a letter that would be cut in two.
  private nonisolated static let longestShown = 319

  public private(set) var content = VaultContent()
  /// The last try to read the list failed.
  public private(set) var hasFailed = false
  public private(set) var shown: ShownItem?
  /// Goes up when the app is no longer in front. A form that holds typed secrets clears itself then.
  public private(set) var leaves = 0
  /// Where the secret stood too when an item was typed in: the title, or an open field. The Mac left it out there.
  public private(set) var leftOut: [ItemId: [String]] = [:]

  /// The work for one try of the passphrase of a file. Only a test takes less.
  public var exportWork = PassphraseFile.work

  /// What was removed last while older backups still hold it.
  public private(set) var stillInBackups: StillInBackups?

  /// The owner's devices, as they were last asked for.
  public internal(set) var devices: [DeviceRecord] = []

  @ObservationIgnored weak var workspace: Workspace?
  @ObservationIgnored private let store: Store
  @ObservationIgnored let engine: SyncEngine
  @ObservationIgnored let clock: any Clock<Duration>
  @ObservationIgnored private var hiding: Task<Void, Never>?
  @ObservationIgnored private var watching: Task<Void, Never>?
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var following: Task<Void, Never>?
  @ObservationIgnored private var readUpTo = -1
  /// The key that this device has asked with.
  @ObservationIgnored var askedWith: String?

  init(workspace: Workspace, store: Store, engine: SyncEngine, clock: any Clock<Duration>) {
    self.workspace = workspace
    self.store = store
    self.engine = engine
    self.clock = clock
  }

  public var ownDevice: DeviceId? { workspace?.deviceId }
  public var now: Date { workspace?.now() ?? Date() }
  public func item(_ id: ItemId) -> VaultItem? { content.items.first { $0.id == id } }

  // MARK: The list

  func open() {
    watching = Task { [weak self, store] in
      for await content in store.observeVault() {
        guard let self else { return }
        self.content = content
        if content.changes != readUpTo { refresh() }
      }
    }
    // The phone hears of this by its session. On the Mac another app can stand in front while this one goes on, so only
    // what is shown goes (VK-18).
    guard let name = Compat.leftFront else { return }
    following = Task { [weak self] in
      for await _ in NotificationCenter.default.notifications(named: name).map({ _ in }) {
        self?.hide()
      }
    }
  }

  func close() {
    watching?.cancel()
    reading?.cancel()
    following?.cancel()
    hide()
  }

  /// The app is not in front any more, or the screen is dark.
  func left() {
    leaves += 1
    hide()
  }

  /// Reads the list again. It is asked for with every new link and with every event that names an item.
  public func refresh() {
    reading?.cancel()
    reading = Task { [weak self] in await self?.read() }
  }

  func read() async {
    guard await engine.isLive else { return }
    let changes = content.changes
    do {
      let answer: VaultItemsAnswer = try await get("/vault/items")
      // Before the store tells of the new list: whoever watches it would else ask for the same list again.
      (readUpTo, hasFailed) = (changes, false)
      try await store.replaceVault(answer)
      try await renewKept()
      // Whoever has looked at the devices once sees there who opens the vault.
      if answer.asks != nil || !devices.isEmpty { try? await readDevices() }
      if try await askToBeLetIn(answer) { try await store.replaceVault(get("/vault/items")) }
    } catch {
      // Without a link the screen says so by itself, and the next one reads again.
      if await engine.isLive, !Task.isCancelled { hasFailed = true }
    }
  }

  /// What bots did with an item, the newest first.
  public func log(of item: ItemId) async throws -> [VaultUse] {
    let answer: VaultItemAnswer = try await get("/vault/items/\(item)")
    return answer.log
  }

  func get<A: Decodable>(_ path: String) async throws -> A {
    do { return try JSONDecoder().decode(A.self, from: await engine.read(path)) } catch {
      throw Self.problem(error)
    }
  }

  static func problem(_ error: any Error) -> any Error {
    if error is TransportError { return VaultProblem.needsLink }
    return switch (error as? DaemonError)?.code {
    case .vaultUnavailable: VaultProblem.notReady
    case .needsDevice: VaultProblem.cannotOpen
    case .conflict:
      (error as? DaemonError)?.body?.waitsForUpdate == true
        ? VaultProblem.updateFirst : VaultProblem.changed
    default: error
    }
  }

  // MARK: Showing

  /// Asks for the face once and shows the item for a while. Nothing of it goes back to the Mac. Without a connection it is
  /// what is kept here, and what is older than the item in the list says so.
  public func show(
    _ item: VaultItem, for seconds: Int = usualTime, inPlace: Bool = false
  ) async throws {
    hide()
    let before = leaves
    let (fields, version, at) = try await opened(
      item, .open, takesEarlier: true, reason: "Show \(item.title)"
    ) { owner, sealed, _ in
      (try owner.open(sealed.envelope), sealed.envelope.version, sealed.at)
    }
    // The app went away while the face was asked for. A value never waits for its return.
    guard leaves == before, let workspace else { return }
    let until = workspace.now().addingTimeInterval(Double(seconds))
    shown = ShownItem(
      id: item.id, fields: fields, until: until, seconds: seconds, isInPlace: inPlace,
      earlier: version < item.version ? ShownItem.Earlier(since: at.map { Date(millis: $0) }) : nil)
    hiding = Task { [weak self, clock] in
      try? await clock.sleep(for: .seconds(seconds))
      if !Task.isCancelled { self?.hide() }
    }
  }

  public func hide() {
    hiding?.cancel()
    hiding = nil
    shown = nil
  }

  /// Opens an item under one gesture. Before the vault is set up the same gesture signs that first.
  func opened<T: Sendable>(
    _ item: VaultItem, _ use: GestureUse, takesEarlier: Bool = false, former: String? = nil,
    reason: String,
    _ work: @escaping @Sendable (OwnerKey, VaultEnvelopeAnswer, any OwnerGesture) throws -> T
  ) async throws -> T {
    guard let workspace else { throw VaultProblem.needsLink }
    guard content.isSetUp else {
      let (owner, gesture) = try await workspace.setUpVault(reason: reason)
      await read()
      let sealed = try await sealedSoon(item)
      if use == .openAndSign { try Self.compare(sealed.envelope, with: item, former: former) }
      return try await Self.apart { try work(owner, $0, $1) }(sealed, gesture)
    }
    try mustOpen()
    // First what is opened, then the face: nobody is asked for one in vain.
    let sealed = try await sealed(item, takesEarlier: takesEarlier)
    if use == .openAndSign { try Self.compare(sealed.envelope, with: item, former: former) }
    let owed = await owed()
    let gesture = try await workspace.gesture(
      owed == nil ? use : .openAndSign, reason: reason + (owed?.words ?? ""))
    let (result, bodies) = try await Self.apart { sealed, gesture in
      let owner = try OwnerKey(sealed.ownerWrap, for: sealed.ownerPub, with: gesture)
      return (try work(owner, sealed, gesture), try owed?.bodies(owner) ?? [])
    }(sealed, gesture)
    if !bodies.isEmpty { Task { try? await self.give(bodies, with: gesture) } }
    return result
  }

  func mustOpen() throws {
    guard content.opens else { throw content.isClosed ? VaultProblem.closed : .cannotOpen }
  }

  /// What the owner signs for is what they see: the list comes from the daemon, and the words of the seal do not open when
  /// somebody changed them (VK-15).
  static func compare(_ e: VaultEnvelope, with item: VaultItem, former: String?) throws {
    guard e.version == item.version else { throw VaultProblem.changed }
    let shown = item.fields.map { VaultFieldName(name: $0.name, secret: $0.secret) }
    guard e.kind == item.kind, e.space == item.space,
      Set(e.fields.map(Name.init)) == Set(shown.map(Name.init))
    else { throw VaultProblem.another }
    let title = e.title ?? ""
    guard title == item.title || title == former else { throw VaultProblem.renamed(title) }
  }
  private struct Name: Hashable {
    let name: String
    let secret: Bool
    init(_ field: VaultFieldName) { (name, secret) = (field.name, field.secret) }
  }

  /// The open fields too: the user name on the page is the one in the seal.
  nonisolated static func compare(_ values: [VaultFieldBytes], with item: VaultItem) throws {
    for field in item.fields where !field.secret {
      let sealed = try values.first { $0.name == field.name }?.value.text()
      // The list has the first part of a long one.
      guard let sealed, let shown = field.value,
        sealed == shown || (shown.utf16.count >= Self.longestShown && sealed.hasPrefix(shown))
      else { throw VaultProblem.another }
    }
  }

  /// Beside the main actor: a key of the Enclave takes its time, and the system may ask there once more.
  nonisolated static func apart<T: Sendable>(
    _ work: @escaping @Sendable (VaultEnvelopeAnswer, any OwnerGesture) throws -> T
  ) -> @Sendable (VaultEnvelopeAnswer, any OwnerGesture) async throws -> T {
    { sealed, gesture in
      do {
        return try await Task.detached { try work(sealed, gesture) }.value
      } catch is VaultBroken { throw VaultProblem.broken }
    }
  }

  /// What is kept here counts for its own version alone. `takesEarlier`: whoever asks says that it is another one.
  func sealed(_ item: VaultItem, takesEarlier: Bool = false) async throws -> VaultEnvelopeAnswer {
    if workspace?.link.isLive == true { return try await envelope(item.id) }
    guard let kept = try await store.kept(item.id),
      takesEarlier || kept.envelope.version == item.version
    else { throw VaultProblem.needsLink }
    return kept
  }

  /// Right after the set-up the Mac still seals what it held for itself.
  private func sealedSoon(_ item: VaultItem) async throws -> VaultEnvelopeAnswer {
    for _ in 0..<20 {
      do { return try await sealed(item) } catch VaultProblem.notReady {
        try await clock.sleep(for: .milliseconds(500))
      }
    }
    return try await sealed(item)
  }

  // MARK: The choice

  /// Confirming a reminder signs the choice as it stands. Never try an unsigned change first:
  /// a newer choice may have reached the Mac while the reminder was on screen.
  public func keepAsking(_ item: VaultItem) async throws {
    guard let workspace else { throw VaultProblem.needsLink }
    func stillWaiting() -> Bool {
      item.choice == .ask && content.wereAlways.contains(item.id) && self.item(item.id) == item
    }
    guard stillWaiting() else { throw VaultProblem.changed }
    let signed = try await workspace.sign(
      body(VaultWish(of: item), item, hostWrap: nil),
      reason: "Keep “Ask me” for \(item.title) and clear its reminder.")
    guard stillWaiting() else { throw VaultProblem.changed }
    try await sendChoice(item, ["authority": workspace.json(signed)])
  }

  /// What lets bots do more is signed, and holds at the Mac before it returns. The rest needs no face, and while Xinu
  /// Host does not answer the item is `closing`. `former`: the other name of the item that the owner was shown.
  public func choose(
    _ wish: VaultWish, for item: VaultItem, former: String? = nil, reason: String
  ) async throws {
    if !wish.isWider(than: item) {
      do { return try await sendChoice(item, fields(wish)) } catch let error as DaemonError
        where error.code == .needsApproval
      {
        // Something changed in between, so that the same wish lets bots do more by now.
      }
    }
    guard let workspace else { throw VaultProblem.needsLink }
    let signed: OwnerSigned
    if wish.choice == .always {
      // Never the key that the daemon names: whoever it belongs to could open the item from then on.
      let hostPub = try await heard().said.hostPub
      let (wrap, gesture) = try await opened(item, .openAndSign, former: former, reason: reason) {
        owner, sealed, gesture in
        try Self.compare(try owner.open(sealed.envelope), with: item)
        return (try owner.hostWrap(of: sealed.envelope, for: hostPub), gesture)
      }
      signed = try await workspace.sign(body(wish, item, hostWrap: wrap), with: gesture)
    } else {
      signed = try await workspace.sign(body(wish, item, hostWrap: nil), reason: reason)
    }
    try await sendChoice(item, ["authority": workspace.json(signed)])
  }

  func body(_ wish: VaultWish, _ item: VaultItem, hostWrap: String?) -> OwnerBody {
    .vaultChoice(
      OwnerVaultChoice(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", item: item.id, version: item.version,
        count: item.count + 1, choice: .init(rawValue: wish.choice.rawValue) ?? .never,
        places: wish.places,
        everyBot: wish.everyBot, bots: wish.everyBot ? [] : wish.bots, limit: wish.limit,
        hostWrap: hostWrap))
  }

  private func fields(_ wish: VaultWish) throws -> JSONObject {
    guard let workspace else { throw VaultProblem.needsLink }
    var fields: JSONObject = [
      "choice": .string(wish.choice.rawValue), "places": try workspace.json(wish.places),
      "everyBot": .bool(wish.everyBot),
      "bots": try workspace.json(wish.everyBot ? [] : wish.bots),
    ]
    if let limit = wish.limit { fields["limit"] = try workspace.json(limit) }
    return fields
  }

  func sendChoice(_ item: VaultItem, _ body: JSONObject) async throws {
    let answer = try await post("/vault/items/\(item.id)/choice", body, as: VaultItemAnswer.self)
    try await store.put(answer.item)
    // An item that left "Always" has a new key, so the sealed form that is kept here opens no more.
    try await renewKept()
  }

  func post<A: Decodable>(_ path: String, _ body: JSONObject = [:], as: A.Type)
    async throws -> A
  {
    do {
      let data = try await engine.now(Mutation(kind: .other, route: "POST \(path)", body: body))
      return try JSONDecoder().decode(A.self, from: data)
    } catch {
      if (error as? DaemonError)?.code == .needsApproval { throw error }
      throw Self.problem(error)
    }
  }

  // MARK: Keeping and removing

  /// "Available offline": the sealed item lies on this device too, and only its own key opens it.
  public func keep(_ item: ItemId) async throws {
    // It can be removed while its sealed form is on the way here.
    guard try await store.keepOffline(envelope(item)) else { throw VaultProblem.changed }
  }
  /// Brings what is kept here up to the version in the list. What the owner gave up or removed meanwhile stays away.
  private func renewKept() async throws {
    for id in try await store.outdated() {
      guard let sealed = try? await envelope(id) else { continue }
      try await store.keepOffline(sealed, ifStillKept: true)
    }
  }
  private func envelope(_ item: ItemId) async throws -> VaultEnvelopeAnswer {
    let sealed: VaultEnvelopeAnswer = try await get("/vault/items/\(item)/envelope")
    guard sealed.envelope.item == item else { throw VaultProblem.broken }
    return sealed
  }
  public func dropKept(_ item: ItemId) async throws { try await store.dropKept(item) }

  /// Everything of it goes, here and on the Mac.
  public func remove(_ item: ItemId) async throws {
    if shown?.id == item { hide() }
    let title = self.item(item)?.title
    let answer = try await post("/vault/items/\(item)/forget", as: VaultForgetAnswer.self)
    stillInBackups = answer.backups.map { StillInBackups(title: title ?? "It", backups: $0) }
    try await store.forgetVaultItem(item)
  }
  public func backupsAreRead() { stillInBackups = nil }

  // MARK: Typing

  /// What was typed into a form. It goes to the Mac at once or not at all, and is kept nowhere here. Nil: it is saved, and
  /// only another device can show it.
  @discardableResult
  public func save(_ given: VaultGivenItem) async throws -> VaultChip? {
    try await saveForm(given).chip
  }

  private func saveForm(_ given: VaultGivenItem) async throws -> VaultAddAnswer {
    let answer = try await add(["item": try json(given)])
    if let item = answer.chip?.item { leftOut[item] = answer.leftOut }
    return answer
  }

  /// What was typed into "Add to the vault". Where it is the new value of an item that was on "Always", the owner signs that
  /// choice again in the same act, for the same places and bots. Without that signature it is on "Ask me", as every new
  /// value is (L18, rule 32), and the list says so.
  @discardableResult
  public func add(
    _ given: VaultGivenItem, reason: (VaultItem) -> String
  ) async throws -> VaultTypedIn {
    let before = content.opens ? content.items.filter { $0.choice == .always } : []
    let saved = try await saveForm(given)
    if let version = saved.version, let old = before.first(where: { $0.id == saved.chip?.item }),
      version > old.version
    {
      // Saving already succeeded. Without a fresh signature the item stays on “Ask me”.
      try? await chooseAgain(old, version: version, reason: reason(old))
    }
    return VaultTypedIn(chip: saved.chip, isUnseen: saved.unseen == true)
  }
  private func chooseAgain(_ old: VaultItem, version: Int, reason: String) async throws {
    let new = (try await get("/vault/items/\(old.id)") as VaultItemAnswer).item
    var expected = VaultWish(of: old)
    expected.choice = .ask
    guard new.id == old.id, new.version == version, new.count == old.count + 1,
      new.kind == old.kind, new.space == old.space, VaultWish(of: new) == expected
    else { return }
    try await choose(VaultWish(of: old), for: new, reason: reason)
  }

  /// Where a program that waits for the owner wants them to sign in. Nil: at no page that may be opened.
  public func page(for form: CardId) async throws -> URL? {
    let answer: SecretOnceAnswer = try await get("/secrets/once/\(form)")
    return URL(string: answer.page).flatMap { $0.scheme == "https" ? $0 : nil }
  }
  /// What that page showed. It goes to that program at once or not at all, and into no vault.
  public func hand(_ code: String, to form: CardId) async throws {
    _ = try await post("/secrets/once/\(form)", ["value": .string(code)], as: JSONValue.self)
  }

  /// A message with something that was typed under the lock. The thread gets its stand-in.
  public func say(before: String, secret: String, after: String, in thread: ThreadId) async throws {
    let words = VaultGivenWords(threadId: thread, before: before, secret: secret, after: after)
    _ = try await add(["words": try json(words)])
  }

  /// What this device read off a photo. The Mac sorts it into fields (R-522). A photo that leaves its message leaves this
  /// device too.
  /// `original`: the scan or the paper itself, which is closed here and lies beside what was read (R-728).
  public func add(
    _ scan: VaultGivenScan, original: VaultOriginal? = nil
  ) async throws -> VaultAddAnswer {
    var scan = scan
    if let original { scan.file = try await bring(original) }
    let saved = try await add(["scan": try json(scan)])
    if let photo = scan.photo, photo.takeOut { try? await store.dropPhoto(photo.blob) }
    refresh()
    return saved
  }

  /// What somebody else sent. The Mac reads that message again by itself, so no word of it is here (L84b).
  public func add(_ sent: VaultGivenSent) async throws -> VaultAddAnswer {
    let saved = try await add(["sent": try json(sent)])
    refresh()
    return saved
  }

  private func add(_ body: JSONObject) async throws -> VaultAddAnswer {
    try await post("/secrets/vault", body, as: VaultAddAnswer.self)
  }

  func json(_ value: some Encodable) throws -> JSONValue {
    guard let workspace else { throw VaultProblem.needsLink }
    return try workspace.json(value)
  }
}
