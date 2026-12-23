import Foundation
import Security

/// The data-protection Keychain: this device only, readable after the first unlock, in the access group of the app.
public struct KeychainVault: SecretVault, StateStorage {
  private let service: String
  private let group: String?

  /// `group` nil means the first access group of the app's entitlements.
  public init(service: String, group: String? = nil) {
    self.service = service
    self.group = group
  }

  private func query(_ name: String?) -> [CFString: Any] {
    var query: [CFString: Any] = [
      kSecClass: kSecClassGenericPassword,
      kSecAttrService: service,
      kSecUseDataProtectionKeychain: true,
      kSecAttrSynchronizable: false,
    ]
    if let name { query[kSecAttrAccount] = name }
    if let group { query[kSecAttrAccessGroup] = group }
    return query
  }

  private func fault(_ status: OSStatus) -> HelperFailure {
    status == errSecInteractionNotAllowed
      ? HelperFailure(.hostLocked, "the Mac was not unlocked since it started")
      : HelperFailure(.toolFailed, "the Keychain answered \(status)")
  }

  public func read(_ name: String) throws -> Data? {
    var query = query(name)
    query[kSecReturnData] = true
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = found as? Data else { throw fault(status) }
    return data
  }

  public func write(_ name: String, _ value: Data) throws {
    let change = [kSecValueData: value] as CFDictionary
    var status = SecItemUpdate(query(name) as CFDictionary, change)
    if status == errSecItemNotFound {
      var item = query(name)
      item[kSecValueData] = value
      item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      status = SecItemAdd(item as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw fault(status) }
  }

  public func delete(_ name: String) throws {
    let status = SecItemDelete(query(name) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw fault(status) }
  }

  public func list() throws -> [StoredSecret] {
    var query = query(nil)
    query[kSecReturnAttributes] = true
    query[kSecMatchLimit] = kSecMatchLimitAll
    var found: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &found)
    if status == errSecItemNotFound { return [] }
    guard status == errSecSuccess, let items = found as? [[CFString: Any]] else {
      throw fault(status)
    }
    return items.compactMap { item in
      (item[kSecAttrAccount] as? String).map {
        StoredSecret(name: $0, changed: item[kSecAttrModificationDate] as? Date)
      }
    }.sorted { $0.name < $1.name }
  }

  private static let state = "state"
  public func load() throws -> Data? { try read(Self.state) }
  public func save(_ data: Data) throws { try write(Self.state, data) }
}
