import Foundation
import Synchronization
import XinuPlatform

/// The book of the alarms, where the notice extension can read it too. It names firings and has none of their words.
/// Only the app writes it.
public final class KeychainAlarmRecords: AlarmRecords {
  private let item: KeychainItem
  private let turn = Mutex(())

  public init(service: String, group: String? = nil) {
    item = KeychainItem(service: service, account: "alarms", group: group)
  }

  public func read() throws -> AlarmBook { try turn.withLock { _ in try load() } }

  public func change<Result: Sendable>(_ work: (inout AlarmBook) -> Result) throws -> Result {
    try turn.withLock { _ in
      let old = try load()
      var book = old
      let result = work(&book)
      if book != old { try item.write(JSONEncoder().encode(book)) }
      return result
    }
  }

  public func clear() throws { try turn.withLock { _ in try item.delete() } }

  private func load() throws -> AlarmBook {
    try item.read().map { try JSONDecoder().decode(AlarmBook.self, from: $0) } ?? AlarmBook()
  }
}
