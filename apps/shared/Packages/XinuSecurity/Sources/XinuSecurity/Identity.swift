import Foundation
import Security
import XinuPlatform
import XinuProtocol
import XinuSigning
import XinuVerify

/// What this device knows about its daemon. It lives in the Keychain and never leaves the device.
public struct Identity: Codable, Sendable, Equatable {
  public var place: HostPlace
  public var daemonPub: String
  public var deviceId: DeviceId
  public var epoch: Int
  /// The keys of this device id. They name the pairing too.
  public private(set) var keys: KeyRef
  /// The last audit entry this device saw, and the epoch in which it saw it.
  public var auditN: Int?
  public var auditHash: String?
  public var auditEpoch: Int?
  /// What the owner still has to hear about that log.
  public var auditNote: AuditNote?
  /// Whether notices on this device say who asks and what for. Off until the owner switches it on (S2).
  public var previews: Bool?
  /// Whether this phone may say roughly where it is: the owner signed it here, or turned it off here. Nil: neither.
  public var nearMe: Bool?
  /// The other devices that the owner knows about. Nil until this one looked for the first time.
  public var knownDevices: [DeviceId]?
  /// When the others came, until the owner says whether they know them.
  public var arrivals: [DeviceId: Millis]?
  /// The key with which Xinu Host itself signs what it says of the vault. It comes from a scanned code and from nowhere
  /// else, so no daemon can put another in its place. Nil when the code named none: then this device wraps the key of the
  /// vault for nobody else (R-314).
  public var hostSignPub: String?
  /// The daemon has the secret by which this device will know it again after a restore.
  public var gaveSecret: Bool?
  /// What the daemon said last of the relays and the owner's choice between them.
  public var link: LinkView?
  /// The Mac that this one came back from, for as long as it may wake up and work beside it.
  public var earlier: EarlierPairing?
  /// What the daemon said last of the lock of its apps, so that this one opens the same way without a connection. Nil:
  /// there is none, or no word of one yet.
  public var lock: KnownLock?
  /// The bots are on the computer of another person, and the owner has not signed yet that they know what that means.
  public var awaitsNotice: Bool?
  /// How the one who runs that computer calls themselves. Nil: it is the owner's own.
  public var hostedBy: String?

  public init(
    place: HostPlace, daemonPub: String, deviceId: DeviceId, epoch: Int, keys: KeyRef,
    hostSignPub: String? = nil
  ) {
    self.place = place
    self.daemonPub = daemonPub
    self.deviceId = deviceId
    self.epoch = epoch
    self.keys = keys
    self.hostSignPub = hostSignPub
  }

  /// A name that is missing here is never written, and nothing else says so.
  private enum CodingKeys: String, CodingKey {
    case place, daemonPub, deviceId, epoch, keys, auditN, auditHash, auditEpoch, auditNote
    case previews, knownDevices, arrivals, hostSignPub, gaveSecret, earlier, link, nearMe, lock
    case awaitsNotice, hostedBy
  }
  private enum OldKeys: String, CodingKey { case host }

  public init(from decoder: any Decoder) throws {
    let values = try decoder.container(keyedBy: CodingKeys.self)
    if let place = try values.decodeIfPresent(HostPlace.self, forKey: .place) {
      self.place = place
    } else {
      // A device that was paired before the link has the name of its host here. It is written anew at the next change.
      let old = try decoder.container(keyedBy: OldKeys.self)
      place = .name(try old.decode(String.self, forKey: .host))
    }
    daemonPub = try values.decode(String.self, forKey: .daemonPub)
    deviceId = try values.decode(DeviceId.self, forKey: .deviceId)
    epoch = try values.decode(Int.self, forKey: .epoch)
    keys = try values.decode(KeyRef.self, forKey: .keys)
    auditN = try values.decodeIfPresent(Int.self, forKey: .auditN)
    auditHash = try values.decodeIfPresent(String.self, forKey: .auditHash)
    auditEpoch = try values.decodeIfPresent(Int.self, forKey: .auditEpoch)
    auditNote = try values.decodeIfPresent(AuditNote.self, forKey: .auditNote)
    previews = try values.decodeIfPresent(Bool.self, forKey: .previews)
    nearMe = try values.decodeIfPresent(Bool.self, forKey: .nearMe)
    knownDevices = try values.decodeIfPresent([DeviceId].self, forKey: .knownDevices)
    arrivals = try values.decodeIfPresent([DeviceId: Millis].self, forKey: .arrivals)
    hostSignPub = try values.decodeIfPresent(String.self, forKey: .hostSignPub)
    gaveSecret = try values.decodeIfPresent(Bool.self, forKey: .gaveSecret)
    link = try values.decodeIfPresent(LinkView.self, forKey: .link)
    earlier = try values.decodeIfPresent(EarlierPairing.self, forKey: .earlier)
    // A record of the lock that cannot be read must never keep the owner out: then there is none until it is heard anew.
    lock = try? values.decodeIfPresent(KnownLock.self, forKey: .lock)
    awaitsNotice = try values.decodeIfPresent(Bool.self, forKey: .awaitsNotice)
    hostedBy = try values.decodeIfPresent(String.self, forKey: .hostedBy)
  }

  public var pairing: PairingId { keys.pairing }

  /// The same device at the same daemon, with its keys under another name.
  public func with(keys: KeyRef) -> Identity {
    var new = self
    new.keys = keys
    return new
  }

  /// What this device knows of the log and of the other devices, at a daemon that is the same one.
  public mutating func keep(of before: Identity) {
    previews = before.previews
    (auditN, auditHash, auditEpoch) = (before.auditN, before.auditHash, before.auditEpoch)
    (auditNote, knownDevices) = (before.auditNote, before.knownDevices)
  }

  /// Every name under which this device keeps keys.
  public var allKeys: [KeyRef] { [keys, earlier?.keys].compactMap(\.self) }

  /// Whether keys and data were made for the daemon that is pinned here.
  public var isBound: Bool { pairing.hasPrefix(KeyRef.mark(daemonPub)) }
}

/// What an app has to know of the lock before it can ask (R-703).
public struct KnownLock: Codable, Sendable, Equatable {
  public var isOn: Bool
  /// So long without use, and the app closes by itself.
  public var idleMinutes: Int
  public var hasPin: Bool
  /// Too many wrong PINs were typed on this device. The face still opens it.
  public var pinRests: Bool

  public init(isOn: Bool, idleMinutes: Int, hasPin: Bool, pinRests: Bool) {
    self.isOn = isOn
    self.idleMinutes = idleMinutes
    self.hasPin = hasPin
    self.pinRests = pinRests
  }
}

/// What is left of a pairing that a restored Mac took over: enough to ask the earlier Mac whether it still works, and
/// to pause it. It signs with the device key by which that Mac knows this device. Its approval key is gone, so nothing can
/// be approved there.
public struct EarlierPairing: Codable, Sendable, Equatable {
  public let place: HostPlace
  public let daemonPub: String
  public let deviceId: DeviceId
  public let epoch: Int
  /// The relay that the owner wanted to that Mac. It holds for the question to it as well.
  public let choice: LinkChoice?
  /// The key by which the link of that Mac knows this device. Nil where it is found by a name.
  public let linkSecret: Data?
  /// When the restored Mac took over.
  public let since: Millis
  /// Where that device key lies since this device got new ones. Nil while it is the present one.
  public var keys: KeyRef?

  public init(_ identity: Identity, linkSecret: Data?, since: Millis) {
    place = identity.place
    daemonPub = identity.daemonPub
    deviceId = identity.deviceId
    epoch = identity.epoch
    choice = identity.link?.choice
    self.linkSecret = linkSecret
    self.since = since
  }
}

public enum AuditNote: Codable, Sendable, Equatable {
  /// Entries that this device saw are gone, or say something else now. It stays until the owner dismisses it with their
  /// face.
  case changed
  /// The Mac was restored from a backup, and so many entries came after it.
  case restored(lost: Int)
}

extension KeyRef {
  /// The first keys for a daemon begin a pairing with it.
  public init(with daemonPub: String) {
    self.init(for: Self.mark(daemonPub) + UUID().uuidString)
  }

  fileprivate static func mark(_ daemonPub: String) -> String {
    sha256Hex(Data(daemonPub.utf8)) + "."
  }
}

/// The journal of the pairing, and the one record that decides what this device is. Each step is written here before it
/// is taken, in a single write, and read at every start.
public enum PairingRecord: Codable, Sendable, Equatable {
  /// A first pairing has begun and is making these keys. They speak for nobody yet.
  case unpaired(to: KeyRef)
  case paired(Identity)
  /// The device gets new keys, for the same Mac or for the one that came back from its backup. Until they are the
  /// present ones the old identity counts.
  case refreshing(Identity, to: KeyRef)
  /// The device goes on with a daemon that has another key. The new identity counts already; what this device keeps
  /// still lies under the old name, and the next opening moves it: all of it for the daemon that came back from a backup
  /// and proved that it is the same one, and only the unsent words, to be copied, for one that did not (R-544).
  case moving(from: Identity, to: Identity, isProven: Bool)
  /// The pairing has ended and its data is being removed. Nothing opens and nothing is paired before that is done. The
  /// name is missing when the record before this one could not be read.
  case wiping(PairingId?, revoked: Bool)

  public var identity: Identity? {
    switch self {
    case .paired(let identity), .refreshing(let identity, _), .moving(_, let identity, _): identity
    case .unpaired, .wiping: nil
    }
  }

  /// The same step with a newer identity.
  public func with(_ identity: Identity) -> PairingRecord {
    switch self {
    case .refreshing(_, let keys): .refreshing(identity, to: keys)
    case .moving(let before, _, let isProven):
      .moving(from: before, to: identity, isProven: isProven)
    case .paired, .unpaired, .wiping: .paired(identity)
    }
  }
}

public protocol IdentityStore: Sendable {
  var noticePictures: NoticePictures? { get }
  func load() throws -> PairingRecord?
  func save(_ record: PairingRecord) throws
  func clear() throws
}

extension IdentityStore {
  public var noticePictures: NoticePictures? { nil }

  /// The present pairing, or nil.
  public func identity() throws -> Identity? {
    try load()?.identity
  }
}

/// One value in the data-protection Keychain, on this device only.
struct KeychainItem: Sendable {
  let service: String
  let account: String
  let group: String?
  /// From when on it can be read.
  var access = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String

  private var query: [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
      kSecUseDataProtectionKeychain as String: true,
    ]
    if let group { query[kSecAttrAccessGroup as String] = group }
    return query
  }

  func read() throws -> Data? {
    var query = query
    query[kSecReturnData as String] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw KeyVaultError.keychain(status) }
    return found as? Data
  }

  func write(_ data: Data) throws {
    let values: [String: Any] = [
      kSecValueData as String: data,
      kSecAttrAccessible as String: access,
    ]
    var status = SecItemUpdate(query as CFDictionary, values as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(query.merging(values) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw KeyVaultError.keychain(status) }
  }

  /// The accounts of all entries of a service.
  static func accounts(service: String, group: String?) throws -> [String] {
    var query = KeychainItem(service: service, account: "", group: group).query
    query[kSecAttrAccount as String] = nil
    query[kSecMatchLimit as String] = kSecMatchLimitAll
    query[kSecReturnAttributes as String] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess else { throw KeyVaultError.keychain(status) }
    return (found as? [[String: Any]] ?? []).compactMap { $0[kSecAttrAccount as String] as? String }
  }

  func delete() throws {
    let status = SecItemDelete(query as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw KeyVaultError.keychain(status)
    }
  }
}

public struct KeychainIdentityStore: IdentityStore {
  private let item: KeychainItem
  public var noticePictures: NoticePictures? {
    NoticePictures(service: item.service, group: item.group)
  }

  public init(service: String, group: String? = nil) {
    item = KeychainItem(service: service, account: "identity", group: group)
  }

  public func load() throws -> PairingRecord? {
    try item.read().map { try JSONDecoder().decode(PairingRecord.self, from: $0) }
  }
  public func save(_ record: PairingRecord) throws { try item.write(JSONEncoder().encode(record)) }
  public func clear() throws { try item.delete() }
}
