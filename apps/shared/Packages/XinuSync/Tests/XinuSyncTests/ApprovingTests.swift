import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuVerify

@testable import XinuSync

/// Whether a Mac that is paired may approve, and how it gets a new key for that (L35, rules 5 to 7).
@MainActor @Suite struct ApprovingTests {
  private let host = FakeDaemon()
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  /// A Mac that the owner's iPhone let in, on a live line.
  private func paired(hasHost: Bool = false) async throws -> (NewMac, Workspace) {
    if await host.threads.isEmpty { await host.add(thread: plainThread()) }
    let mac = NewMac(host, hasHost: hasHost, folder: folder)
    await mac.client.start()
    _ = mac.begin()
    await mac.letIn(try await mac.shownCode())
    try await eventually("open") {
      mac.client.offering == nil && (try? opened(mac.client)) != nil
    }
    let workspace = try opened(mac.client)
    try await eventually("live") { workspace.link.isLive }
    try await eventually("the talk is here") {
      try await workspace.store.thread(thread, limit: 1).thread != nil
    }
    try await eventually("the host has the secret") { mac.identity?.gaveSecret == true }
    mac.clock.letGo()
    return (mac, workspace)
  }

  /// The same with other fingers than the ones that the key was made for.
  private func pairedBefore() async throws -> (NewMac, Workspace) {
    let (mac, workspace) = try await paired()
    mac.vault.state.withLock { $0.changeFaces() }
    await workspace.lookForHost()
    #expect(workspace.approving == .changed && workspace.approving.canPairAgain)
    return (mac, workspace)
  }

  private func cutOff(_ workspace: Workspace) async throws {
    await host.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("no line") { !workspace.link.isLive }
  }

  // MARK: A new key

  @Test func otherFingersGetANewKeyAndNothingElseChanges() async throws {
    defer { clean() }
    let (mac, first) = try await pairedBefore()
    let before = try #require(mac.identity)
    let old = try #require(mac.vault.approvalKeyId(before.keys))
    let signPub = try mac.vault.signers(before.keys).device.publicKey
    let place = mac.places.last?.link
    await first.ownerState.type(unsent("canary draft"), in: thread)
    #expect(mac.begin() == .begun)
    let code = try await mac.shownCode()
    #expect(mac.client.offering?.isRenewal == true && mac.client.offering?.willApprove == true)
    // The daemon knows the Mac by both keys, and has no need to call it.
    #expect(code.offer.signPub == signPub && code.offer.link?.relays == [])
    #expect(code.offer.link?.id == mac.vault.linkSecret(before.keys).flatMap(LinkKeys.publicKey))
    #expect(mac.places.last?.link == place, "no other place was opened")
    let new = try #require(code.offer.approvePub.flatMap(Wire.keyId))
    #expect(new != old && !first.canApprove && mac.identity?.keys == before.keys)

    await host.letIn(code, by: FakeDaemon.place, as: first.deviceId)
    try await eventually("let in") { mac.client.offering == nil }
    let second = try opened(mac.client)
    let now = try #require(mac.identity)
    #expect(second.canApprove && second.deviceId == first.deviceId)
    #expect(now.deviceId == before.deviceId && now.keys.pairing == before.keys.pairing)
    #expect(now.keys != before.keys && mac.vault.approvalKeyId(now.keys) == new)
    #expect(await host.approvalKey(of: second.deviceId) == new)
    mac.vault.state.withLock {
      #expect(Array($0.device.keys) == [now.keys] && Array($0.approval.keys) == [now.keys])
      #expect(Array($0.link.keys) == [now.keys])
    }
    #expect(try await second.store.composer(thread).text.text == "canary draft")
    try await eventually("live") { second.link.isLive }
    #expect(await host.seen.allSatisfy { !$0.path.contains("revoke") })
    await second.close()
  }

  @Test func aNewKeyThatNobodyLetsInGoesAgain() async throws {
    defer { clean() }
    let (mac, workspace) = try await pairedBefore()
    let keys = try #require(mac.identity).keys
    let isAsBefore = {
      #expect(mac.identity?.keys == keys && workspace.approving == .changed)
      mac.vault.state.withLock {
        #expect(Array($0.device.keys) == [keys] && Array($0.approval.keys) == [keys])
        #expect(Array($0.link.keys) == [keys])
      }
      guard case .paired? = mac.identities.load() else {
        Issue.record("something is left over")
        return
      }
    }
    _ = mac.begin()
    let first = try await mac.shownCode()
    try await eventually("its time runs") { mac.clock.isHolding }
    mac.clock.letGo()
    try await eventually("over") { mac.step == .over }
    isAsBefore()
    // The next code has a key of its own, and the owner leaves it.
    mac.clock.holdsNext(.milliseconds(OfferCode.life))
    mac.client.offering?.show()
    let second = try await mac.shownCode()
    #expect(second.offer.approvePub != first.offer.approvePub)
    #expect(second.offer.signPub == first.offer.signPub)
    await mac.client.endOffer()
    isAsBefore()
    #expect(try opened(mac.client) === workspace)
    await workspace.close()
  }

  /// Nobody is at a Mac that closed, and letting it in would open it.
  @Test func theCodeGoesWhenTheAppCloses() async throws {
    defer { clean() }
    let (mac, _) = try await pairedBefore()
    let keys = try #require(mac.identity).keys
    _ = mac.begin()
    let code = try await mac.shownCode()
    await mac.client.take(.locked)
    #expect(mac.client.offering == nil && mac.client.isLocked)
    let id = try #require(mac.identity).deviceId
    await host.letIn(code, by: FakeDaemon.place, as: id)
    try await eventually("its keys are gone") {
      mac.vault.state.withLock { Array($0.approval.keys) == [keys] }
    }
    #expect(mac.client.isLocked && mac.identity?.keys == keys)
  }

  /// The daemon cannot say which key it counts, so the Mac comes the long way, as a new device.
  @Test func withoutALineItComesAsANewDevice() async throws {
    defer { clean() }
    let (mac, first) = try await pairedBefore()
    let before = try #require(mac.identity)
    let signPub = try mac.vault.signers(before.keys).device.publicKey
    let link = mac.vault.linkSecret(before.keys).flatMap(LinkKeys.publicKey)
    try await cutOff(first)
    _ = mac.begin()
    let code = try await mac.shownCode()
    #expect(mac.client.offering?.isRenewal == false && mac.client.offering?.isFirst == false)
    #expect(code.offer.signPub != signPub && code.offer.link?.id != link)
    await host.turn { $0.unreachable = nil }
    await mac.letIn(code)
    try await eventually("let in") { mac.client.offering == nil }
    let second = try opened(mac.client)
    #expect(second.canApprove && second.deviceId != first.deviceId)
    #expect(mac.identity?.keys.pairing == before.keys.pairing)
    try await eventually("the device before goes") {
      await host.seen.contains { $0.path == "/devices/\(first.deviceId)/revoke" }
    }
    await second.close()
  }

  /// The app ends before one of its writes. The next start finds one set of keys, and what the owner can do about it.
  @Test(arguments: 0..<7) func anEndAtAnyStepLeavesOneSetOfKeys(_ steps: Int) async throws {
    defer { clean() }
    let (mac, workspace) = try await pairedBefore()
    mac.end.after(steps)
    _ = mac.begin()
    try await eventually("a code or the end") { mac.isShown || mac.end.came }
    if mac.isShown {
      await host.letIn(
        try await mac.shownCode(), by: FakeDaemon.place, as: workspace.deviceId)
    }
    // An app that ended holds no store. This one still runs, so it has to be through and let go of its own first.
    try await eventually("it is through") { mac.isThrough }
    if let left = try? opened(mac.client) { await left.close() }
    let next = mac.relaunched()
    await next.client.start()
    let keys = try #require(next.identity).keys
    let after = try opened(next.client)
    #expect(after.deviceId == workspace.deviceId)
    #expect(after.canApprove || after.approving.canPairAgain)
    mac.vault.state.withLock {
      #expect(Array($0.device.keys) == [keys] && Array($0.approval.keys) == [keys])
    }
    if after.canApprove {
      #expect(await host.approvalKey(of: after.deviceId) == mac.vault.approvalKeyId(keys))
    }
    await after.close()
  }

  // MARK: A host that was restored

  @Test func aRestoredHostTakesTheMacBack() async throws {
    defer { clean() }
    let (mac, first) = try await paired()
    let before = try #require(mac.identity)
    let new = FakeDaemon(host: "b.example.net")
    await new.restore(from: host.backup)
    try await cutOff(first)
    await first.ownerState.type(unsent("canary draft"), in: thread)
    _ = mac.begin()
    let code = try await mac.shownCode()
    mac.road.lead(to: new)
    await new.letIn(code, by: FakeDaemon.place)
    mac.places.last?.call(new.transport)
    try await eventually("let in") { mac.client.offering == nil }
    let second = try opened(mac.client)
    try await eventually("live") { second.link.isLive }
    let now = try #require(mac.identity)
    #expect(now.daemonPub == new.publicKey && now.isBound && second.canApprove)
    #expect(now.earlier?.daemonPub == before.daemonPub)
    // Only a claim at Xinu Host names the device from before. The restore has ended that one, so nobody revokes it.
    #expect(second.deviceId != before.deviceId)
    #expect(await new.rePairs.isEmpty)
    #expect(await new.seen.allSatisfy { !$0.path.contains("revoke") })
    #expect(await new.ledgers.count == 1, "what was removed is told before anything is read")
    #expect(try await second.store.composer(thread).text.text == "canary draft")
    #expect(mac.vault.state.withLock { $0.approval.count } == 1)
    await second.close()
  }

  /// `RePairTwoClients` (ST-70). The phone comes back first, and the Mac days later. Neither brings the other along, and
  /// what each of them had not sent waits there until the owner says so.
  @Test func eachDeviceComesBackByItself() async throws {
    defer { clean() }
    let other = folder.appendingPathExtension("phone")
    defer { try? FileManager.default.removeItem(at: other) }
    let (mac, first) = try await paired()
    let new = FakeDaemon(host: "b.example.net")
    let phone = Phone([host, new], folder: other)
    await phone.client.start()
    let there = try await phone.pair(.first, host)
    try await eventually("the host has its secret") { phone.identity?.gaveSecret == true }
    try await eventually("the talk is there") {
      try await there.store.thread(thread, limit: 1).thread != nil
    }
    await new.restore(from: host.backup)
    try await cutOff(first)
    try await eventually("no line there") { !there.link.isLive }
    try await first.say("from the Mac")
    try await there.say("from the phone")

    phone.client.beginPairing(.newKeys)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(new.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    let back = try opened(phone.client)
    try await eventually("the phone is back") { back.link.isLive }
    #expect(await new.rePairs.map(\.deviceId) == [there.deviceId])
    #expect(try await back.store.outbox().map(\.state) == [.held])
    #expect(mac.identity?.daemonPub == host.publicKey && !first.link.isLive)

    _ = mac.begin()
    let code = try await mac.shownCode()
    mac.road.lead(to: new)
    await new.letIn(code, by: FakeDaemon.place)
    mac.places.last?.call(new.transport)
    try await eventually("let in") { mac.client.offering == nil }
    let second = try opened(mac.client)
    try await eventually("the Mac is back") { second.link.isLive }
    #expect(await new.rePairs.map(\.deviceId) == [there.deviceId], "an offer names no device")
    #expect(await new.ledgers.count == 2, "each brings its own")
    #expect(try await second.store.outbox().map(\.state) == [.held])
    #expect(second.canApprove && back.canApprove && back.link.isLive)
    #expect(await new.messages.isEmpty, "nothing goes by itself")
    for one in [second, back] { await one.close() }
  }

  /// Whoever has the owner's iPhone let it in, and it is not the host that this Mac knew.
  @Test func anotherHostGetsNothing() async throws {
    defer { clean() }
    let (mac, workspace) = try await paired()
    let before = try #require(mac.identity)
    let other = FakeDaemon(host: "b.example.net")
    try await cutOff(workspace)
    _ = mac.begin()
    let code = try await mac.shownCode()
    mac.road.lead(to: other)
    await other.letIn(code, by: FakeDaemon.place)
    mac.places.last?.call(other.transport)
    try await eventually("it says so") { mac.step == .failed(.anotherHost) }
    #expect(mac.identity?.keys == before.keys && mac.identity?.daemonPub == before.daemonPub)
    #expect(mac.vault.state.withLock { Array($0.device.keys) } == [before.keys])
    #expect(
      await other.seen.allSatisfy { ["/pair/status", "/pair/successor"].contains($0.path) })
    await mac.client.endOffer()
    #expect(try opened(mac.client) === workspace)
    await workspace.close()
  }

  // MARK: Xinu Host on the same Mac

  @Test func aMacThatGetsXinuHostApprovesNoLonger() async throws {
    defer { clean() }
    let (mac, workspace) = try await paired()
    let keys = try #require(mac.identity).keys
    let old = try #require(mac.vault.approvalKeyId(keys))
    #expect(workspace.canApprove)
    mac.desks.isHere.withLock { $0 = true }
    await workspace.lookForHost()
    #expect(workspace.approving == .hostHere && !workspace.approving.canPairAgain)
    let dropped = { await host.seen.filter { $0.path.hasSuffix("/drop-approval") } }
    let said = try JSONDecoder().decode(
      DropApprovalRequest.self, from: try #require(await dropped().first).body)
    #expect(said.keyId == old && said.hostInstalled == true)
    #expect(mac.vault.state.withLock { $0.approval.isEmpty && Array($0.device.keys) == [keys] })
    #expect(await host.approvalKey(of: workspace.deviceId) == nil)
    await workspace.lookForHost()
    #expect(await dropped().count == 1, "it says so once")
    #expect(workspace.link.isLive, "it reads and writes as before")
    await workspace.close()
  }

  /// Until the daemon heard it the key stays, and signs nothing.
  @Test func withoutALineTheKeyWaitsForTheDaemon() async throws {
    defer { clean() }
    let (mac, workspace) = try await paired()
    let keys = try #require(mac.identity).keys
    try await cutOff(workspace)
    mac.desks.isHere.withLock { $0 = true }
    await workspace.lookForHost()
    #expect(workspace.approving == .hostHere && mac.vault.approvalKeyId(keys) != nil)
    await host.turn { $0.unreachable = nil }
    try await eventually("the daemon heard it") { mac.vault.approvalKeyId(keys) == nil }
    #expect(await host.approvalKey(of: workspace.deviceId) == nil)
    await workspace.close()
  }

  /// The owner signed on another device that this Mac may approve all the same (accepted risk 20).
  @Test func itKeepsApprovingWhereTheOwnerSignedThat() async throws {
    defer { clean() }
    let (mac, workspace) = try await paired()
    await host.turn { $0.settings.choices["mac_approval_on_host"] = .string("allow") }
    mac.desks.isHere.withLock { $0 = true }
    await workspace.lookForHost()
    #expect(workspace.canApprove)
    #expect(await host.seen.allSatisfy { !$0.path.hasSuffix("/drop-approval") })
    // And then it may get a new key too.
    mac.vault.state.withLock { $0.changeFaces() }
    await workspace.lookForHost()
    #expect(workspace.approving == .changed)
    _ = mac.begin()
    let offer = try await mac.shownCode().offer
    #expect(offer.hostInstalled && offer.approvePub != nil)
    #expect(mac.client.offering?.canPairHere == false, "the host here gives no such right")
    await mac.client.endOffer()
    // Taken back, it holds from then on.
    await host.turn { $0.settings.choices["mac_approval_on_host"] = .string("deny") }
    await workspace.lookForHost()
    #expect(workspace.approving == .hostHere)
    await workspace.close()
  }

  // MARK: A sensor that rests

  @Test func aClosedLidIsNoLostKey() async throws {
    defer { clean() }
    let (mac, workspace) = try await paired()
    let keys = try #require(mac.identity).keys
    mac.vault.state.withLock { $0.isResting = true }
    await #expect(throws: WorkspaceError.cannotApprove) {
      try await workspace.submit(
        .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "Go on")
    }
    #expect(workspace.approving == .resting && !workspace.approving.canPairAgain)
    #expect(mac.vault.approvalKeyId(keys) != nil)
    mac.vault.state.withLock { $0.isResting = false }
    await workspace.touched()
    #expect(workspace.canApprove)
    await workspace.close()
  }
}
