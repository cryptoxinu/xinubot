import Foundation
import Security
import XinuPlatform
import XinuProtocol

/// What this device knows about its daemon. It lives in the Keychain and never leaves the device.
public struct Identity: Codable, Sendable, Equatable {
  public var host: String
  public var daemonPub: String
  public var deviceId: DeviceId
  public var epoch: Int
  /// The keys of this device id. They name the pairing too.
  public let keys: KeyRef
  /// The last audit entry this device saw (lane L09b compares it).
  public var auditN: Int?
  public var auditHash: String?

  public init(host: String, daemonPub: String, deviceId: DeviceId, epoch: Int, keys: KeyRef) {
    self.host = host
    self.daemonPub = daemonPub
    self.deviceId = deviceId
    self.epoch = epoch
    self.keys = keys
  }

  public var pairing: PairingId { keys.pairing }
}

/// The one record that decides what this device is. It changes in a single write, so after a crash the pairing is there
/// whole or not at all.
public enum PairingRecord: Codable, Sendable, Equatable {
  case paired(Identity)
  /// The pairing has ended and its data is being removed. Nothing opens and nothing is paired before that is done.
  case leaving(revoked: Bool)
}

public protocol IdentityStore: Sendable {
  func load() throws -> PairingRecord?
  func save(_ record: PairingRecord) throws
  func clear() throws
}

extension IdentityStore {
  /// The present pairing, or nil.
  public func identity() throws -> Identity? {
    if case .paired(let identity) = try load() { identity } else { nil }
  }
}

/// One value in the data-protection Keychain, on this device only.
struct KeychainItem: Sendable {
  let service: String
  let account: String
  let group: String?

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
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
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

  public init(service: String, group: String? = nil) {
    item = KeychainItem(service: service, account: "identity", group: group)
  }

  public func load() throws -> PairingRecord? {
    try item.read().map { try JSONDecoder().decode(PairingRecord.self, from: $0) }
  }
  public func save(_ record: PairingRecord) throws { try item.write(JSONEncoder().encode(record)) }
  public func clear() throws { try item.delete() }
}
