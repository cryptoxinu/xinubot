import CryptoKit
import Foundation
import Security

/// Where a Mac keeps the key that seals its store.
public protocol StoreKeys: Sendable {
  /// Nil when there is none. While the Mac is locked it throws.
  func read() throws -> Data?
  /// A new one, in the place of any before.
  func make() throws -> Data
  func destroy() throws
}

/// One entry of the data-protection Keychain: this device only, and only while its owner is logged in and it is not locked.
public struct KeychainStoreKey: StoreKeys {
  private let item: KeychainItem

  public init(service: String) {
    item = KeychainItem(
      service: service, account: "store", group: nil,
      access: kSecAttrAccessibleWhenUnlockedThisDeviceOnly as String)
  }

  public func read() throws -> Data? { try item.read() }

  public func make() throws -> Data {
    let key = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    try item.write(key)
    return key
  }

  public func destroy() throws { try item.delete() }
}
