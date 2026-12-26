import Backup
import DaemonHost
import Foundation
import HelperCore
import Synchronization
import XinuProtocol

@testable import XinuHost

final class MemoryVault: SecretVault {
  let items = Mutex<[String: Data]>([:])
  /// What each call throws, as a Keychain that is locked or broken does.
  let fault = Mutex<ErrorCode?>(nil)
  func read(_ name: String) throws -> Data? { items.withLock { $0[name] } }
  func write(_ name: String, _ value: Data) throws { items.withLock { $0[name] = value } }
  func delete(_ name: String) throws { items.withLock { _ = $0.removeValue(forKey: name) } }
  func list() throws -> [StoredSecret] {
    if let code = fault.withLock({ $0 }) { throw HelperFailure(code, "no") }
    return items.withLock { $0.keys.sorted().map { StoredSecret(name: $0, changed: nil) } }
  }
}

final class MemoryStorage: StateStorage {
  let data = Mutex<Data?>(nil)
  func load() throws -> Data? { data.withLock { $0 } }
  func save(_ new: Data) throws { data.withLock { $0 = new } }
}

struct NoPlace: PlaceMemory {
  func load() -> BackupPlace? { nil }
  func save(_ place: BackupPlace?) {}
}

struct NoCommands: CommandRunner {
  func run(_ path: String, _ arguments: [String]) async -> CommandResult? { nil }
}

struct NoLaunchd: Launchd {
  func disable(_ label: String) async -> Bool { true }
  func enable(_ label: String) async -> Bool { true }
  func unload(_ label: String) async {}
  func isLoaded(_ label: String) async -> Bool? { false }
  func isDisabled(_ label: String) async -> Bool? { false }
}

struct FakeCode: CodeChecking {
  var signed: [String: SigningIdentity]
  func isSigned(_ path: String, by identity: SigningIdentity) -> Bool { signed[path] == identity }
}

let testConfig = HostConfig([
  "XinuTeam": "TEAM", "CFBundleIdentifier": "test.host", "XinuDaemonId": "test.daemon",
  "XinuClientId": "test.client", "XinuAgentLabel": "test.host.agent",
  "XinuOfferService": "test.offer", "XinuPlaceId": "test.place",
  "CFBundleShortVersionString": "1.0",
])!
