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
  /// The last audit entry this device saw (lane L09b compares it).
  public var auditN: Int?
  public var auditHash: String?

  public init(host: String, daemonPub: String, deviceId: DeviceId, epoch: Int) {
    self.host = host
    self.daemonPub = daemonPub
    self.deviceId = deviceId
    self.epoch = epoch
  }
}

public protocol IdentityStore: Sendable {
  func load() throws -> Identity?
  func save(_ identity: Identity) throws
  func clear() throws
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

  public func load() throws -> Identity? {
    try item.read().map { try JSONDecoder().decode(Identity.self, from: $0) }
  }
  public func save(_ identity: Identity) throws { try item.write(JSONEncoder().encode(identity)) }
  public func clear() throws { try item.delete() }
}
