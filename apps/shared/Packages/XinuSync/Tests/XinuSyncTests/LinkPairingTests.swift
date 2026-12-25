import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

@testable import XinuSync

/// Pairing with a code that names the link. The host lets a key in only while it is on the list, as `xinu-link` does.
@MainActor @Suite("link.code_key") struct LinkPairingTests {
  private let daemon: FakeDaemon
  private let mac: Mac
  private let vault = SoftwareVault()
  private let identities = MemoryIdentityStore()
  private let door = Door()
  private let line = DeadLine()
  private let place = LinkPlace(
    id: LinkKeys.publicKey(of: LinkKeys.newSecret()) ?? "",
    relays: [LinkRelay(kind: .free, url: "https://relay.example.net")])

  init() {
    daemon = FakeDaemon()
    mac = Mac(daemon)
  }

  private func code(of daemon: FakeDaemon? = nil) async throws -> (text: String, key: String) {
    let given = try #require(PairingCode(scanned: (daemon ?? self.daemon).qr))
    let code = PairingCode(.link(place), daemonKeyHash: given.daemonKeyHash, code: given.code)
    let secret = LinkKeys.secret(ofCode: try #require(bytes(ofBase64url: given.code)))
    return (try canonicalJson(code), try #require(LinkKeys.publicKey(of: secret)))
  }

  private func client(_ mirror: any MirrorVault = MemoryVault()) -> Client {
    let (mac, door, place, line) = (mac, door, place, line)
    return Client(
      platform: Platform(
        keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(),
        session: TestSession()),
      identities: identities,
      transport: { asked, secret in
        guard asked == .link(place), let key = secret.flatMap(LinkKeys.publicKey(of:)) else {
          return nil
        }
        return Listed(inner: mac.daemon.transport, key: key, door: door, line: line)
      }, clock: QuickClock())
  }

  private func pairing(_ client: Client) async throws -> Pairing {
    await client.start()
    client.beginPairing(.first)
    return try #require(client.pairing)
  }

  @Test("the phone's own key takes the place of the code's")
  func ownKey() async throws {
    let code = try await code()
    door.list([code.key])
    await daemon.turn { $0.macSaysYes = nil }
    let client = client()
    let pairing = try await pairing(client)
    await pairing.scanned(code.text, deviceName: "Test phone")
    guard case .match = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    let own = try #require(door.told)
    #expect(own != code.key && LinkKeys.isPublicKey(own))
    #expect(door.callers == [code.key], "the key of the phone counts for nothing yet")
    let answer = Task { await pairing.answer(match: true) }
    try await eventually("it asks") {
      await daemon.seen.filter { $0.path == "/pair/status" }.count > 1
    }
    // The Mac says yes.
    door.list([own])
    await daemon.turn { $0.macSaysYes = true }
    await answer.value
    #expect(pairing.step == .done)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    #expect(try identities.identity()?.place == .link(place))
    // The next start calls with the same key.
    await workspace.close()
    door.forget()
    let again = self.client()
    await again.start()
    guard case .open(let second) = again.phase else {
      Issue.record("not open again")
      return
    }
    try await eventually("live again") { second.link.isLive }
    #expect(door.callers == [own])
    await second.close()
  }

  @Test("what is here can be read without the key of the link, and pairing again brings it back")
  func withoutTheKey() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let mirror = FolderVault(folder: folder)
    let code = try await code()
    door.list([code.key])
    let first = client(mirror)
    await daemon.add(thread: plainThread())
    try await pair(first, .first, code.text)
    guard case .open(let workspace) = first.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("the talk is here") {
      try await workspace.store.thread(thread, limit: 1).thread != nil
    }
    await workspace.close()
    vault.state.withLock { $0.link = [:] }
    let again = client(mirror)
    await again.start()
    guard case .open(let second) = again.phase else {
      Issue.record("it does not open: \(again.phase)")
      return
    }
    try await eventually("it asks for a new pairing") { second.link == .notListed }
    #expect(try await second.store.thread(thread, limit: 1).thread?.title == "Plans")
    door.list([code.key])
    await daemon.showCode()
    try await pair(again, .newKeys, code.text)
    guard case .open(let third) = again.phase else {
      Issue.record("not open after the pairing")
      return
    }
    try await eventually("live") { third.link.isLive }
    #expect(try await third.store.thread(thread, limit: 1).thread?.title == "Plans")
    await third.close()
  }

  /// R-544 over the link: the Mac is asked with the key of its code alone, and the phone brings a link key of its own to
  /// the daemon that comes from a backup, whether it is known there or begins anew.
  @Test("after a restore the Mac proves itself over the link first", arguments: [true, false])
  func afterARestore(isProven: Bool) async throws {
    let code = try await code()
    door.list([code.key])
    let client = client()
    try await pair(client, .first, code.text)
    try await eventually("the Mac knows how to prove itself") {
      await daemon.continuity.count == 1
    }
    let former = try #require(door.told)
    let restored = FakeDaemon(host: "b.example.net")
    let secrets = isProven ? await Array(daemon.continuity.values) : [Continuity().secret]
    await restored.turn { ($0.epoch, $0.restoredSecrets, $0.macSaysYes) = (9, secrets, nil) }
    mac.daemon = restored
    let next = try await self.code(of: restored)
    door.forget()
    door.list([next.key])
    client.beginPairing(.afterRestore)
    let pairing = try #require(client.pairing)
    await pairing.scanned(next.text, deviceName: "Test phone")
    if !isProven {
      #expect(pairing.step == .unproven)
      #expect(await restored.seen.map(\.path) == ["/pair/successor"])
      #expect(door.told == nil)
      await pairing.goOnAsNewDevice()
    }
    guard case .match = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    let own = try #require(door.told)
    #expect(own != former && own != next.key)
    #expect(door.callers == [next.key])
    #expect(await (restored.rePair != nil) == isProven)
    let answer = Task { await pairing.answer(match: true) }
    // The key of the code stays on the list until the phone has given its answer.
    try await eventually("it asks") {
      await restored.seen.contains { $0.path == "/pair/status" }
    }
    door.list([own])
    await restored.turn { $0.macSaysYes = true }
    await answer.value
    #expect(pairing.step == .done)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    let identity = try #require(try identities.identity())
    #expect(identity.place == .link(place))
    #expect(vault.state.withLock { Array($0.link.keys) } == [identity.keys])
    await workspace.close()
  }

  /// The Mac says yes as soon as it is asked, and lets in the key that the phone named.
  private func pair(_ client: Client, _ reason: PairingReason, _ code: String) async throws {
    await daemon.turn { $0.macSaysYes = nil }
    await client.start()
    client.beginPairing(reason)
    let pairing = try #require(client.pairing)
    await pairing.scanned(code, deviceName: "Test phone")
    let answer = Task { await pairing.answer(match: true) }
    let own = try #require(door.told)
    door.add(own)
    await daemon.turn { $0.macSaysYes = true }
    await answer.value
    try #require(pairing.step == .done)
  }

  @Test("a no of the Mac takes both keys off the list, and the phone keeps none")
  func declined() async throws {
    let code = try await code()
    door.list([code.key])
    await daemon.turn { $0.macSaysYes = nil }
    let client = client()
    let pairing = try await pairing(client)
    await pairing.scanned(code.text, deviceName: "Test phone")
    door.list([])
    await pairing.answer(match: true)
    #expect(pairing.step == .failed(.declined))
    #expect(vault.state.withLock { $0.link.isEmpty && $0.device.isEmpty })
    #expect(try identities.identity() == nil)
    withExtendedLifetime(client) {}
  }

  /// The first words over the old network are lost without a sound. Nothing here waits for the patience of a line.
  @Test(
    "another network in the middle of a pairing is not noticed",
    arguments: ["/hello", "/pair/status"])
  func anotherNetwork(lost: String) async throws {
    let code = try await code()
    door.list([code.key])
    await daemon.turn { $0.macSaysYes = nil }
    line.lose(lost)
    let client = client()
    let pairing = try await pairing(client)
    let scan = Task { await pairing.scanned(code.text, deviceName: "Test phone") }
    if lost == "/hello" {
      try await eventually("it hangs") { line.hangs }
      daemon.way.change()
    }
    await scan.value
    guard case .match = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    let answer = Task { await pairing.answer(match: true) }
    if lost == "/pair/status" {
      try await eventually("it hangs") { line.hangs }
      daemon.way.change()
    }
    try await eventually("it asks again") {
      await daemon.seen.contains { $0.path == "/pair/status" }
    }
    door.list([try #require(door.told)])
    await daemon.turn { $0.macSaysYes = true }
    await answer.value
    #expect(pairing.step == .done)
    if case .open(let workspace) = client.phase { await workspace.close() }
  }

  @Test("a code whose time ran out opens nothing")
  func ended() async throws {
    let client = client()
    let pairing = try await pairing(client)
    await pairing.scanned(try await code().text, deviceName: "Test phone")
    #expect(pairing.step == .failed(.declined))
    #expect(await daemon.seen.isEmpty)
    #expect(vault.state.withLock { $0.link.isEmpty })
    withExtendedLifetime(client) {}
  }
}

/// The daemon behind the link: another one after a restore.
private final class Mac: Sendable {
  private let state: Mutex<FakeDaemon>
  init(_ daemon: FakeDaemon) { state = Mutex(daemon) }
  var daemon: FakeDaemon {
    get { state.withLock { $0 } }
    set { state.withLock { $0 = newValue } }
  }
}

/// The list of the host, and who called.
private final class Door: Sendable {
  private let state = Mutex<(list: Set<String>, callers: Set<String>, told: String?)>(([], [], nil))
  /// Who was let in.
  var callers: Set<String> { state.withLock { $0.callers } }
  /// The link key that the phone named when it paired.
  var told: String? { state.withLock { $0.told } }
  func list(_ keys: Set<String>) { state.withLock { $0.list = keys } }
  func add(_ key: String) { state.withLock { _ = $0.list.insert(key) } }
  func forget() { state.withLock { ($0.callers, $0.told) = ([], nil) } }

  func enter(_ key: String, _ request: WireRequest) throws {
    try state.withLock { state in
      guard state.list.contains(key) else { throw TransportError.notListed(word: nil) }
      state.callers.insert(key)
      if request.path.hasSuffix("/pair/complete"),
        let signed = try? JSONDecoder().decode(SignedPairing.self, from: request.body.whole()),
        let body = try? JSONDecoder().decode(PairingBody.self, from: Data(signed.body.utf8))
      {
        state.told = body.linkPub
      }
    }
  }
}

/// Loses one request without a word, as a line does whose network is gone. Only a cancelled caller comes back.
private final class DeadLine: Sendable {
  private let state = Mutex<(lost: String?, hangs: Bool)>((nil, false))
  var hangs: Bool { state.withLock { $0.hangs } }
  func lose(_ path: String) { state.withLock { $0.lost = path } }

  func pass(_ request: WireRequest) async throws {
    let isLost = state.withLock { state in
      guard let lost = state.lost, request.path.hasSuffix(lost) else { return false }
      state = (nil, true)
      return true
    }
    if isLost { try await Task.sleep(for: .seconds(3600)) }
  }
}

private struct Listed: Transport {
  let inner: any Transport
  let key: String
  let door: Door
  let line: DeadLine
  var path: PathState { inner.path }
  var pathChanges: AsyncStream<PathState> { inner.pathChanges }
  func send(_ request: WireRequest) async throws -> WireAnswer {
    try door.enter(key, request)
    try await line.pass(request)
    return try await inner.send(request)
  }
  func open(_ request: WireRequest) async throws -> any Socket {
    try door.enter(key, request)
    return try await inner.open(request)
  }
}
