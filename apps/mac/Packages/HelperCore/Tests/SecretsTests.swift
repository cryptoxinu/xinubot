import Foundation
import Synchronization
import Testing
import XinuProtocol

@testable import HelperCore

/// Does one thing right after a name was read, as if somebody else came in between.
private final class InterruptedVault: SecretVault {
  let inner = MemoryVault()
  private let next = Mutex<(name: String, work: @Sendable () -> Void)?>(nil)

  func after(reading name: String, _ work: @escaping @Sendable () -> Void) {
    next.withLock { $0 = (name, work) }
  }
  func read(_ name: String) throws -> Data? {
    let value = try inner.read(name)
    let work = next.withLock { next -> (@Sendable () -> Void)? in
      guard let one = next, one.name == name else { return nil }
      next = nil
      return one.work
    }
    work?()
    return value
  }
  func write(_ name: String, _ value: Data) throws { try inner.write(name, value) }
  func delete(_ name: String) throws { try inner.delete(name) }
  func list() throws -> [StoredSecret] { try inner.list() }
}

/// Two that come at the same moment. Each does its work as if the other were not there.
@Suite("secrets-together") struct SecretsTests {
  private let vault = InterruptedVault()
  private let secrets: Secrets
  init() { secrets = Secrets(vault: vault) }

  /// Another one begins `work` after `name` was read here. It gets time to end first, if nothing holds it.
  private func meanwhile(
    _ name: String, _ work: @escaping @Sendable () throws -> Void
  ) -> DispatchGroup {
    let group = DispatchGroup()
    group.enter()
    vault.after(reading: name) {
      Thread.detachNewThread {
        #expect(throws: Never.self) { try work() }
        group.leave()
      }
      _ = group.wait(timeout: .now() + 0.5)
    }
    return group
  }

  @Test func whatTheOwnerPutsInStandsWhenAnotherDeviceIsReleased() throws {
    try secrets.putAside("provider.a", .string("theirs"), by: "dev_a")
    let other = meanwhile("provider.a") { [secrets] in
      try secrets.put("provider.a", .string("the owner's"))
    }
    try secrets.releaseAside(of: "dev_a")
    other.wait()
    #expect(try secrets.get("provider.a") == "the owner's")
  }

  @Test func whatIsDeletedDoesNotComeBackWithAnEntry() throws {
    func entry(_ name: String) -> JSONValue {
      .object(["entry": .string(name), "value": .string("x")])
    }
    try secrets.put("connector.a", entry("client"))
    let other = meanwhile("connector.a") { [secrets] in try secrets.delete("connector.a") }
    try secrets.put("connector.a", entry("secret"))
    other.wait()
    #expect(try secrets.list().isEmpty)
  }
}

@Suite("house.keys") struct HouseKeyTests {
  private let vault = MemoryVault()
  private let secrets: Secrets
  init() { secrets = Secrets(vault: vault) }

  @Test func theKeysOfTheHouseAreForItsProgramAndNotForTheDaemon() throws {
    for name in ["house.fabric", "house.link.lost"] {
      try secrets.houseStore(name, Data("key".utf8))
      #expect(try secrets.houseRead(name) == Data("key".utf8))
      #expect(throws: HelperFailure.self) { try secrets.get(name) }
      #expect(throws: HelperFailure.self) { try secrets.put(name, .string("x")) }
      #expect(throws: HelperFailure.self) { try secrets.store(name, "{}") }
      #expect(throws: HelperFailure.self) { try secrets.delete(name) }
    }
    #expect(try secrets.list().isEmpty, "the owner typed none of them")
    try secrets.houseStore("house.fabric", Data())
    #expect(try secrets.houseRead("house.fabric") == nil)
    // One that could make up names could fill the Keychain with what no removal knows of.
    for name in [
      "house", "house.other", "house.link", "house.link.a1", "house.x.a", "provider.a",
      "network.mark",
    ] {
      #expect(throws: HelperFailure.self, "\(name)") { try secrets.houseRead(name) }
      #expect(throws: HelperFailure.self, "\(name)") { try secrets.houseStore(name, Data([1])) }
    }
  }

  @Test func theKeyOfTheMarkIsMadeOnceAndHasNoName() throws {
    let key = try secrets.networkKey()
    #expect(try key.count == 32 && secrets.networkKey() == key)
    #expect(throws: HelperFailure.self) { try secrets.get("network.mark") }
    #expect(try secrets.list().isEmpty)
  }
}
