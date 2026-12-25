import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// The namespace `vault`: it seals what the owner gave, and gives back only what it sealed in the last 10 minutes. It
/// writes nothing of a value anywhere, and its errors name none.
public final class VaultSealer: NamespaceHandling {
  static let ownerName = "vault.owner_pub"
  static let installationName = "vault.installation"
  static let recoveryName = "vault.recovery_pub"
  /// A secret shorter than this shows none of its characters.
  static let shortestWithEnding = 8
  static let endingLength = 4

  let host: any VaultHostKey
  let vault: any SecretVault
  let state: StateBox
  let clock: any HostClock
  let undo: VaultUndo
  let guesses: VaultGuesses
  let paper: VaultPaper
  /// Without one no device believes this Mac who else opens the vault, so each wraps for itself alone.
  let signer: (any HostSigning)?
  private let installation = Mutex<String?>(nil)

  public init(
    host: any VaultHostKey, vault: any SecretVault, state: StateBox, clock: any HostClock,
    signer: (any HostSigning)? = nil
  ) {
    self.host = host
    self.vault = vault
    self.state = state
    self.clock = clock
    self.signer = signer
    paper = VaultPaper(clock: clock)
    undo = VaultUndo(clock: clock)
    guesses = VaultGuesses(clock: clock, vault: vault)
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    do {
      return try answer(method, params)
    } catch is VaultBroken {
      throw HelperFailure(.vaultUnavailable, "an item of the vault cannot be opened")
    }
  }

  private func answer(_ method: HelperMethod, _ params: JSONValue) throws -> JSONValue {
    let p = params.fields
    switch method {
    case .vaultSeal: return try jsonValue(try seal(p))
    case .vaultPutBack:
      let words = try undo.open(
        p["said"]?.text ?? "", of: try fromJSON(VaultEnvelope.self, p["envelope"] ?? .null),
        for: p["op"]?.text ?? "")
      return .object(["said": .array(try words.map { .string(try $0.text()) })])
    case .vaultForget:
      undo.forget(p["item"]?.text ?? "")
      try markGone(p["item"]?.text ?? "")
      return .object(["ok": .bool(true)])
    case .vaultSettle: return try jsonValue(try settle(fromJSON(VaultSettleParams.self, params)))
    case .vaultKeys: return try jsonValue(try keys(fromJSON(VaultKeysParams.self, params)))
    case .vaultSetup: return try jsonValue(try setUp(fromJSON(VaultSetupParams.self, params)))
    case .vaultRekey: return try jsonValue(try rekey(fromJSON(VaultSetupParams.self, params)))
    case .vaultLetIn: return try jsonValue(try letIn(fromJSON(VaultLetInParams.self, params)))
    case .vaultChoose: return try jsonValue(try choose(fromJSON(VaultChooseParams.self, params)))
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  /// The owner's key, once the vault is set up.
  func ownerKey() throws -> P256.KeyAgreement.PublicKey? {
    guard let data = try vault.read(Self.ownerName) else { return nil }
    guard let key = try? P256.KeyAgreement.PublicKey(x963Representation: data) else {
      throw VaultBroken()
    }
    return key
  }

  /// The random name of this vault, made once and bound into every envelope that is sealed here. One of another vault
  /// needs no look at the name: its way in opens nothing here, unless the owner made one for this Mac.
  func ownInstallation() throws -> String {
    try installation.withLock { held in
      if let held { return held }
      let name: String
      if let data = try vault.read(Self.installationName) {
        guard let text = String(data: data, encoding: .utf8), bytes(ofBase64url: text)?.count == 16
        else { throw VaultBroken() }
        name = text
      } else {
        name = base64url(SymmetricKey(size: .bits128).withUnsafeBytes { Data($0) })
        try vault.write(Self.installationName, Data(name.utf8))
      }
      held = name
      return name
    }
  }

  // MARK: Seal

  /// One item of the request. The values are taken out of the parameters by hand: `fromJSON` would copy them once more.
  private struct Given {
    let item: String
    let kind: VaultKind
    /// What the daemon calls it. A device shows it to the owner before they sign for it (VK-15).
    let title: String?
    let fields: [VaultFieldBytes]
    let ending: String?
    let said: [SecretBytes]
    let known: [VaultKnown]

    init(_ p: JSONObject) throws {
      item = p["item"]?.text ?? ""
      kind = try fromJSON(VaultKind.self, p["kind"] ?? .null)
      title = p["title"]?.text.flatMap { $0.isEmpty ? nil : $0 }
      known = try fromJSON([VaultKnown].self, p["known"] ?? .array([]))
      said = (p["said"]?.items ?? []).map { SecretBytes(copying: ($0.text ?? "").utf8) }
      var ending: String?
      fields = try (p["fields"]?.items ?? []).map { field in
        let field = field.fields
        let text = field["value"]?.text ?? ""
        guard text.utf8.count <= Secrets.largest else {
          throw HelperFailure(.invalidArgument, "a field has at most 64 KB")
        }
        if field["ending"] == .bool(true), text.count >= VaultSealer.shortestWithEnding {
          ending = String(text.suffix(VaultSealer.endingLength))
        }
        return VaultFieldBytes(
          name: field["name"]?.text ?? "", secret: field["secret"] == .bool(true),
          value: SecretBytes(copying: text.utf8))
      }
      self.ending = ending
      guard !fields.isEmpty, Set(fields.map(\.name)).count == fields.count else {
        throw HelperFailure(.invalidArgument, "an item has fields, each once")
      }
    }

    /// What tells one thing of its kind from another: its first secret, or its first field when it has none.
    var main: VaultFieldBytes { fields.first(where: \.secret) ?? fields[0] }
  }

  private func seal(_ p: JSONObject) throws -> VaultSealResult {
    let space = p["space"]?.text ?? ""
    // For another key than the devices hold nobody could open it, so it stays open for this Mac until one is agreed.
    let owner = try ownerKey().flatMap { key in
      p["ownerPub"]?.text == base64url(key.x963Representation) ? key : nil
    }
    let items = try (p["items"]?.items ?? []).map { item in
      try seal(Given(item.fields), space: space, owner: owner)
    }
    // Before anybody hears what was equal: an answer that is not counted is a free guess.
    try guesses.keep()
    return VaultSealResult(items: items)
  }

  private func seal(
    _ given: Given, space: String, owner: P256.KeyAgreement.PublicKey?
  ) throws -> VaultSealed {
    var opened: [(known: VaultKnown, key: SymmetricKey, fields: [VaultFieldBytes])] = []
    for known in given.known
    where known.envelope.space == space && known.envelope.kind == given.kind {
      guard let wrap = known.hostWrap else { continue }
      do {
        let key = try VaultBox.unwrap(wrap, with: host, VaultBox.header(known.envelope))
        opened.append((known, key, try VaultBox.open(known.envelope, key)))
      } catch is VaultBroken {
        // A damaged item must not keep the owner from saving another one.
        continue
      }
    }
    let holds = { (fields: [VaultFieldBytes], one: VaultFieldBytes) in
      fields.contains { $0.name == one.name && $0.value.isEqual(to: one.value) }
    }
    // Above the limit it answers as for a value that it has never seen.
    for (known, key, fields) in opened
    where try guesses.allows(known.envelope.item) && holds(fields, given.main) {
      if given.fields.allSatisfy({ holds(fields, $0) }) {
        let e = known.envelope
        undo.hold(key, item: e.item, version: e.version)
        return VaultSealed(
          item: e.item, version: e.version, how: .same, ending: given.ending,
          said: try VaultBox.sealSaid(given.said, key, VaultBox.header(e)))
      }
      return try version(given, of: known, over: fields, owner: owner)
    }
    if let (known, _, fields) = opened.first(where: \.known.named) {
      return try version(given, of: known, over: fields, owner: owner)
    }
    if let known = given.known.first(where: { $0.hostWrap == nil }) {
      return try write(
        given, item: known.envelope.item, version: known.newest + 1, space: space,
        title: known.envelope.title, given.fields, how: .pending, owner: owner,
        forHost: owner == nil)
    }
    return try write(
      given, item: given.item, version: 1, space: space, title: nil, given.fields, how: .new,
      owner: owner, forHost: owner == nil)
  }

  /// What the new words do not name stays as it was: a new password leaves the code seed alone.
  private func version(
    _ given: Given, of known: VaultKnown, over old: [VaultFieldBytes],
    owner: P256.KeyAgreement.PublicKey?
  ) throws -> VaultSealed {
    let named = Dictionary(uniqueKeysWithValues: given.fields.map { ($0.name, $0) })
    let fields =
      old.map { named[$0.name] ?? $0 }
      + given.fields.filter { one in !old.contains { $0.name == one.name } }
    let isAlways = state.now.chosen(known.envelope.item).choice == .always
    return try write(
      given, item: known.envelope.item, version: known.newest + 1, space: known.envelope.space,
      title: known.envelope.title, fields, how: .version, owner: owner,
      forHost: owner == nil || isAlways)
  }

  /// `title`: of the version before. A later one keeps it, as the owner knows the item by that name.
  private func write(
    _ given: Given, item: String, version: Int, space: String, title: String?,
    _ fields: [VaultFieldBytes], how: VaultSealed.How, owner: P256.KeyAgreement.PublicKey?,
    forHost: Bool
  ) throws -> VaultSealed {
    let title = title ?? given.title
    let key = SymmetricKey(size: .bits256)
    let names = fields.map { VaultFieldName(name: $0.name, secret: $0.secret) }
    let installation = try ownInstallation()
    let header = VaultBox.header(
      installation: installation, item: item, version: version, space: space, kind: given.kind,
      title: title, fields: names)
    let envelope = VaultEnvelope(
      installation: installation, item: item, version: version, space: space, kind: given.kind,
      title: title, fields: names,
      sealed: try VaultBox.seal(fields, key, header),
      owner: try owner.map { try VaultBox.wrap(key, to: $0, header) },
      // Until it is sealed for the owner, the paper opens it on another Mac.
      recovery: owner != nil
        ? nil : try recoveryKey().map { try VaultBox.wrap(key, to: $0, header) })
    let hostWrap = forHost ? try VaultBox.wrap(key, to: try host.publicKey(), header) : nil
    let said = try VaultBox.sealSaid(given.said, key, header)
    undo.hold(key, item: item, version: version)
    return VaultSealed(
      item: item, version: version, how: how, ending: given.ending, envelope: envelope,
      hostWrap: hostWrap, said: said)
  }

  // MARK: Settle

  /// Seals provisional versions again for the owner alone. The key is new, so an old copy of the host's wrap opens
  /// nothing of what lies in the database from then on. Each has its own answer: one that this Mac cannot open, as after
  /// a backup of another vault was read back, keeps no other from being sealed.
  private func settle(_ p: VaultSettleParams) throws -> VaultSettleResult {
    guard let owner = try ownerKey() else {
      throw HelperFailure(.needsDevice, "the vault has no key of the owner yet")
    }
    // The daemon asks this of an item only when it is not on "Always" there, so it is so no more here.
    for item in Set(p.items.map(\.envelope.item)) where state.now.chosen(item).choice == .always {
      try backToAsk(item)
    }
    return VaultSettleResult(items: try settle(p.items, for: owner))
  }

  func settle(_ items: [VaultSettleItem], for owner: P256.KeyAgreement.PublicKey) throws
    -> [VaultSettled]
  {
    try items.map { one in
      do {
        return try settle(one, for: owner)
      } catch is VaultBroken {
        return VaultSettled(item: one.envelope.item, version: one.envelope.version)
      }
    }
  }

  private func settle(
    _ one: VaultSettleItem, for owner: P256.KeyAgreement.PublicKey
  ) throws -> VaultSettled {
    let e = one.envelope
    let header = VaultBox.header(e)
    let old = try key(of: one, header)
    let key = SymmetricKey(size: .bits256)
    let fields = try VaultBox.open(e, old)
    let said = try one.said.map {
      try VaultBox.sealSaid(try VaultBox.openSaid($0, old, header), key, header)
    }
    let envelope = VaultEnvelope(
      installation: e.installation, item: e.item, version: e.version, space: e.space, kind: e.kind,
      title: e.title, fields: e.fields,
      sealed: try VaultBox.seal(fields, key, header),
      owner: try VaultBox.wrap(key, to: owner, header))
    undo.replace(key, item: e.item, version: e.version)
    return VaultSettled(item: e.item, version: e.version, envelope: envelope, said: said)
  }

  /// What came from another Mac opens with the paper key alone, while it is held here.
  private func key(of one: VaultSettleItem, _ header: Data) throws -> SymmetricKey {
    do {
      return try VaultBox.unwrap(one.hostWrap, with: host, header)
    } catch is VaultBroken {
      guard let wrap = one.envelope.recovery, let paper = paper.key else { throw VaultBroken() }
      return try VaultBox.unwrap(wrap, with: paper, header)
    }
  }
}
