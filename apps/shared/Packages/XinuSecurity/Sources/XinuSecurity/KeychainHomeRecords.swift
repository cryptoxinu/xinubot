import Foundation
import XinuPlatform

/// Where home is, in the keychain of this phone alone: no backup and no other device has it, and a locked phone can still
/// tell that its owner has left.
public struct KeychainHomeRecords: HomeRecords {
  private let item: KeychainItem

  public init(service: String) {
    item = KeychainItem(service: service, account: "home", group: nil)
  }

  public func read() throws -> HomeBook {
    try item.read().map { try JSONDecoder().decode(HomeBook.self, from: $0) } ?? HomeBook()
  }
  public func write(_ book: HomeBook) throws { try item.write(JSONEncoder().encode(book)) }
  public func clear() throws { try item.delete() }
}
