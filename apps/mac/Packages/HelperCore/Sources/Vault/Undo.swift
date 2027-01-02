import CryptoKit
import Foundation
import Synchronization
import XinuProtocol
import XinuSigning
import XinuVaultBox

/// The keys of what was sealed in the last 10 minutes, in memory alone, so that a wrong catch goes back without the
/// owner's face. A restart of the helper ends it early.
final class VaultUndo: Sendable {
  static let seconds: Double = 600

  private struct Held {
    let key: SymmetricKey
    /// What the words are bound to.
    let header: Data
    let until: Date
    /// Which operation has opened which of the owner's words. The same one may ask again, when its answer was lost.
    var opened: [String: String] = [:]
  }
  private struct Name: Hashable {
    let item: String
    let version: Int
  }
  private let held = Mutex<[Name: Held]>([:])
  private let clock: any HostClock

  init(clock: any HostClock) { self.clock = clock }

  func hold(_ key: SymmetricKey, item: String, version: Int, _ header: Data) {
    let name = Name(item: item, version: version)
    held.withLock { held in
      let opened = held[name]?.opened ?? [:]
      held[name] = Held(
        key: key, header: header, until: clock.now().addingTimeInterval(Self.seconds),
        opened: opened)
    }
    Task { [weak self, clock] in
      try? await clock.sleep(seconds: Self.seconds)
      self?.drop()
    }
  }

  /// After a new key was made for a version. Its time does not begin again.
  func replace(_ key: SymmetricKey, item: String, version: Int) {
    let name = Name(item: item, version: version)
    held.withLock { held in
      if let old = held[name] {
        held[name] = Held(key: key, header: old.header, until: old.until)
      }
    }
  }

  /// To seal more words with, while it is held.
  func key(of item: String, version: Int) throws -> (SymmetricKey, header: Data) {
    drop()
    guard let one = held.withLock({ $0[Name(item: item, version: version)] }) else {
      throw HelperFailure(.needsDevice, "nothing of this version is held here now")
    }
    return (one.key, one.header)
  }

  func open(_ said: String, of envelope: VaultEnvelope, for op: String) throws -> [SecretBytes] {
    drop()
    let name = Name(item: envelope.item, version: envelope.version)
    return try held.withLock { held in
      guard let one = held[name], one.opened[said] ?? op == op else {
        throw HelperFailure(.needsDevice, "only a device of the owner opens this now")
      }
      let words = try VaultBox.openSaid(said, one.key, VaultBox.header(envelope))
      held[name]?.opened[said] = op
      return words
    }
  }

  func forget(_ item: String) {
    held.withLock { held in held = held.filter { $0.key.item != item } }
  }

  /// How many keys are held.
  var count: Int { held.withLock { $0.count } }

  private func drop() {
    let now = clock.now()
    held.withLock { held in held = held.filter { $0.value.until > now } }
  }
}
