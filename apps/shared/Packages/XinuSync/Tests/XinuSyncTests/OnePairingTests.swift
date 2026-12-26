import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

/// ST-174. Everything on the device belongs to one pairing. Nothing that was made for one Mac reaches another.
@MainActor @Suite struct OnePairingTests {
  let mac = FakeDaemon(host: "a.example.net")
  let other = FakeDaemon(host: "b.example.net")
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func phone() -> Phone { Phone([mac, other], folder: folder) }
  private func clean() { try? FileManager.default.removeItem(at: folder) }

  /// Pairs with the first Mac and leaves unsent words, a file and a half-written text behind.
  private func pairedWithWork() async throws -> Phone {
    await mac.add(thread: plainThread())
    let phone = phone()
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    try await eventually("the talk is here") {
      try await workspace.store.thread(thread, limit: 1).thread != nil
    }
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await mac.turn { $0.unreachable = .hostSilent }
    let file = try await workspace.attach(
      Data("canary file".utf8), name: "c.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await workspace.say("canary words")
    await workspace.ownerState.type(unsent("canary draft"), in: thread)
    return phone
  }

  /// Not one byte of the first pairing.
  private func isClean(_ daemon: FakeDaemon, _ location: SourceLocation = #_sourceLocation) async {
    for request in await daemon.seen {
      let text =
        request.path + " " + request.device + " " + String(decoding: request.body, as: UTF8.self)
      #expect(!text.contains("canary") && !text.contains(thread), sourceLocation: location)
      #expect(!request.path.contains("revoke"), sourceLocation: location)
    }
  }

  /// A Mac from before the link refuses a claim with a field that it does not know.
  @Test func aMacWithANameHearsNothingOfTheLink() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    _ = try await phone.pair(.first, mac)
    let claims = await mac.seen.filter { $0.path == "/pair/complete" }
    #expect(claims.count == 2)
    for claim in claims {
      #expect(!String(decoding: claim.body, as: UTF8.self).contains("linkPub"))
    }
    #expect(phone.vault.state.withLock { $0.link.isEmpty })
  }

  @Test func newKeysAreOnlyForTheSameMac() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    phone.vault.state.withLock { $0.changeFaces() }
    phone.client.beginPairing(.newKeys)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(other.qr, deviceName: "Test phone")
    #expect(pairing.step == .unproven)
    await isClean(other)
    guard case .open(let workspace) = phone.client.phase else {
      Issue.record("the old pairing is gone")
      return
    }
    #expect(try await workspace.store.outbox().count == 2)
  }

  /// R-544. Without the proof nothing is said to it, nothing is handed over, and what was not sent is here to be copied.
  @Test func aMacWithoutTheProofGetsANewDevice() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    var old = try #require(phone.identity)
    // How far the log of the first Mac was read, and that something in it was not right.
    (old.auditN, old.auditHash, old.auditEpoch) = (900, "of the first Mac", 1)
    (old.auditNote, old.knownDevices) = (.changed, [old.deviceId])
    phone.identities.save(.paired(old))
    let oldKey = try phone.vault.signers(old.keys).device.keyId
    // Another one was restored there, and it knows other devices.
    let stranger = FakeDaemon(host: "c.example.net")
    await stranger.enrol("dev_9", signPub: "", secret: base64url(LinkKeys.newSecret()))
    await other.restore(from: stranger.backup)
    phone.client.beginPairing(.newKeys)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(other.qr, deviceName: "Test phone")
    #expect(pairing.step == .unproven)
    #expect(await other.seen.map(\.path) == ["/pair/successor"])
    #expect(await other.seen.allSatisfy { $0.device.isEmpty })
    #expect(phone.identity == old)
    #expect(pairing.waiting == 2 && pairing.unsent == 1, "what unpairing would take along")

    await pairing.goOnAsNewDevice()
    await pairing.answer(match: true)
    try #require(pairing.step == .done)
    guard case .open(let workspace) = phone.client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    #expect(await other.rePairs.isEmpty)
    let new = try #require(phone.identity)
    #expect(try phone.vault.signers(new.keys).device.keyId != oldKey)
    // It may have looked into the log of the new one already.
    #expect(new.auditN != 900 && new.auditHash != old.auditHash && new.auditNote == nil)
    #expect(new.knownDevices?.contains(old.deviceId) != true)
    #expect(await other.ledgers.allSatisfy(\.isEmpty))
    try await eventually("the words are kept") { workspace.kept.count == 3 }
    #expect(await workspace.former.unsent() == 3, "unpairing would take them along")
    let words = workspace.kept.flatMap(\.blocks).compactMap {
      if case .text(let text) = $0 { text.text } else { nil }
    }
    #expect(words == ["canary words", "canary draft"])
    let file = try #require(workspace.kept.flatMap(\.files).first)
    #expect(workspace.store.file(file) == Data("canary file".utf8))
    // Nothing sends them, not even a tap that means another message.
    for item in workspace.kept { try await workspace.outbox.resend(item.id) }
    await workspace.pauseSync()
    await workspace.resumeSync()
    try await eventually("live again") { workspace.link.isLive }
    await isClean(other)

    await workspace.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let third) = again.client.phase else {
      Issue.record("it does not open again")
      return
    }
    try await eventually("still there") { third.kept.count == 3 }
    try await third.discardKept()
    try await eventually("gone") { third.kept.isEmpty }
    #expect(third.store.file(file) == nil)
    await isClean(other)
    await third.close()
  }

  /// A phone that was paired before the secret was there gives it at the next opening, once.
  @Test func anOlderPairingGivesItsSecretToo() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    try await eventually("given") { phone.identity?.gaveSecret == true }
    let first = await mac.secrets
    var identity = try #require(phone.identity)
    identity.gaveSecret = nil
    phone.identities.save(.paired(identity))
    await workspace.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let second) = again.client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("said") { again.identity?.gaveSecret == true }
    #expect(await mac.secrets == first)
    await second.close()
  }

  @Test func anotherMacBeginsWithNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    // Nobody answers, and removing the pairing works all the same.
    await phone.client.wipe()
    let second = try await phone.pair(.first, other)
    #expect(try await second.store.outbox().isEmpty)
    #expect(try await second.store.thread(thread, limit: 1).thread == nil)
    await second.pauseSync()
    await second.resumeSync()
    try await eventually("live again") { second.link.isLive }
    await isClean(other)
    // The app ended. Two that write to one database get in each other's way.
    await second.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let third) = again.client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { third.link.isLive }
    #expect(try await third.store.outbox().isEmpty)
    await isClean(other)
  }

  @Test func aFailedRemovalBlocksTheNextPairing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    phone.mirror.breaks.withLock { $0 = true }
    await phone.client.wipe()
    guard case .notRemoved = phone.client.phase else {
      Issue.record("nobody is told: \(phone.client.phase)")
      return
    }
    phone.client.beginPairing(.first)
    #expect(phone.client.pairing == nil)
    // It stays so after a start, and nothing of it opens.
    let again = phone.relaunched()
    await again.client.start()
    guard case .notRemoved = again.client.phase else {
      Issue.record("forgotten: \(again.client.phase)")
      return
    }
    again.mirror.breaks.withLock { $0 = false }
    await again.client.wipe()
    let second = try await again.pair(.first, other)
    #expect(try await second.store.outbox().isEmpty)
    await isClean(other)
  }

  /// The system's service for notices can stand still. The keys must not wait for it, and neither must the next pairing.
  @Test func aRemovalDoesNotWaitForTheNotices() async throws {
    defer { clean() }
    let (vault, notifier) = (SoftwareVault(), SilentNotifier())
    let keys = KeyRef(with: mac.publicKey)
    _ = vault.makeDeviceKey(keys)
    let identities = MemoryIdentityStore(
      Identity(
        place: .name(mac.host), daemonPub: mac.publicKey, deviceId: "dev_1", epoch: 1, keys: keys))
    let client = Client(
      platform: Platform(
        keys: vault, mirror: MemoryVault(), notifier: notifier, links: TestLinks(),
        session: TestSession()),
      identities: identities, transport: { _, _ in nil }, clock: QuickClock())
    let wiping = Task { await client.wipe(revoked: true) }
    try await eventually("the welcome") {
      if case .unpaired = client.phase { true } else { false }
    }
    #expect(client.wasRevoked)
    #expect(throws: (any Error).self) { try vault.signers(keys) }
    // It answers after all, and then the old notices go.
    notifier.answer()
    await wiping.value
    try await eventually("gone") { notifier.withdrawn == ["old"] }
  }

  /// A reminder that was set for later would still show its words on a phone that was removed.
  @Test func aRemovalTakesWhatWasScheduled() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    phone.notifier.show(Notice(id: "shown", title: "", body: "canary"))
    phone.notifier.schedule(
      Notice(id: "later", title: "", body: "canary"), .at(.distantFuture))
    await phone.client.wipe()
    try await eventually("nothing is left") {
      phone.notifier.delivered().isEmpty && phone.notifier.pending().isEmpty
    }
  }

  @Test func aSecondCodeMeansUnpairFirst() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    #expect(phone.client.beginPairing(.first) == .alreadyPaired)
    // Twice at once, with the other Mac's valid code.
    #expect(phone.client.beginPairing(.newKeys) == .begun)
    #expect(phone.client.beginPairing(.newKeys) == .busy)
    let pairing = try #require(phone.client.pairing)
    async let one: Void = pairing.scanned(other.qr, deviceName: "Test phone")
    async let two: Void = pairing.scanned(other.qr, deviceName: "Test phone")
    _ = await (one, two)
    #expect(pairing.step == .unproven)
    // While the app starts again, and while it waits for Face ID.
    let again = phone.relaunched()
    #expect(again.client.beginPairing(.first) == .alreadyPaired)
    again.session.set(opens: false)
    await again.client.start()
    #expect(again.client.isLocked)
    #expect(again.client.beginPairing(.first) == .alreadyPaired)
    // While its data is being removed, and after that failed.
    phone.mirror.breaks.withLock { $0 = true }
    await phone.client.wipe()
    #expect(phone.client.beginPairing(.first) == .alreadyPaired)
    // It was asked once for its proof, and heard nothing of who asks.
    #expect(await other.seen.map(\.path) == ["/pair/successor"])
    #expect(await other.seen.allSatisfy { $0.device.isEmpty })
    await isClean(other)
  }

  /// The journal says what comes before it is done. The last word is that the Mac has the secret of this device.
  @Test func everyStepIsWrittenDownFirst() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    phone.end.forget()
    let first = try await phone.pair(.first, mac)
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await first.pauseSync()
    #expect(
      // Once it is connected, the journal also keeps what the phone knows of the Mac.
      phone.end.log.prefix(6) == [
        "unpaired", "device key", "approval key", "paired", "other keys go", "store",
      ])
    phone.end.forget()
    phone.vault.state.withLock { $0.changeFaces() }
    await mac.showCode()
    let second = try await phone.pair(.newKeys, mac)
    try await eventually("it has the new one") { phone.identity?.gaveSecret == true }
    await second.pauseSync()
    #expect(
      // What the first one was writing as it was paused can still come before.
      phone.end.log.drop(while: { $0 == "paired" }).prefix(6) == [
        "refreshing", "device key", "approval key", "paired", "other keys go", "store",
      ])
    phone.end.forget()
    await phone.client.wipe()
    #expect(phone.end.log == ["wiping", "other keys go", "stores go", "nothing"])
  }

  @Test func aRefusedPairingLeavesTheJournalAsItWas() async throws {
    defer { clean() }
    await mac.turn { $0.macSaysYes = false }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    guard case .unpaired = phone.identities.load() else {
      Issue.record("nothing written down")
      return
    }
    await pairing.answer(match: true)
    #expect(pairing.step == .failed(.declined))
    #expect(phone.identities.load() == nil)
    #expect(phone.vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
  }

  /// Keys and data were made for one daemon key. A record that names another opens nothing.
  @Test func anotherKeyOpensNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    if case .open(let workspace) = phone.client.phase { await workspace.close() }
    let old = try #require(phone.identity)
    phone.identities.save(
      .paired(
        Identity(
          place: .name(other.host), daemonPub: other.publicKey, deviceId: old.deviceId, epoch: 1,
          keys: old.keys)))
    let again = phone.relaunched()
    await again.client.start()
    guard case .broken = again.client.phase else {
      Issue.record("it opened")
      return
    }
    #expect(await other.seen.isEmpty)
    #expect(await other.greetings == 0)
  }

  /// Unpaired without a network. A notification and a copy in the viewer are data of the pairing too.
  @Test func unpairingLeavesNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let workspace = try opened(phone.client)
    phone.notifier.show(Notice(id: "canary", title: "Plans", body: "canary"))
    phone.notifier.setBadge(3)
    let copy = try workspace.store.viewerCopy(Data("canary".utf8), named: "c.txt")
    #expect(copy.path.hasPrefix(folder.path))
    await phone.client.wipe()
    #expect(!FileManager.default.fileExists(atPath: folder.path))
    #expect(phone.vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
    #expect(phone.notifier.state.withLock { $0.shown.isEmpty && $0.badge == 0 })
    #expect(phone.identities.load() == nil)
  }

  @Test func lateWordsOfTheOldMacChangeNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let old = try opened(phone.client)
    await phone.client.wipe()
    let second = try await phone.pair(.first, other)
    await old.engine.onRevoked()
    await old.engine.onEpoch(9)
    guard case .open(let still) = phone.client.phase, still === second else {
      Issue.record("the old Mac closed the new pairing")
      return
    }
    #expect(phone.identity?.epoch == 1)
  }

  @Test func onePairingAtATime() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let first = try #require(phone.client.pairing)
    phone.client.beginPairing(.first)
    #expect(phone.client.pairing === first)
    // Two codes in the picture at once.
    async let one: Void = first.scanned(mac.qr, deviceName: "Test phone")
    async let two: Void = first.scanned(other.qr, deviceName: "Test phone")
    _ = await (one, two)
    #expect(await mac.seen.count + other.seen.count == 1)
  }

  @Test func whatWasCancelledNeverCounts() async throws {
    defer { clean() }
    await mac.turn { $0.macSaysYes = nil }
    let phone = phone()
    await phone.client.start()
    phone.client.beginPairing(.first)
    let first = try #require(phone.client.pairing)
    await first.scanned(mac.qr, deviceName: "Test phone")
    let late = Task { await first.answer(match: true) }
    try await eventually("it waits") { first.step == .waiting }
    await phone.client.endPairing()
    let second = try await phone.pair(.first, other)
    await mac.turn { $0.macSaysYes = true }
    await late.value
    guard case .open(let still) = phone.client.phase, still === second else {
      Issue.record("the cancelled pairing took over")
      return
    }
    #expect(phone.identity?.daemonPub == other.publicKey)
    await second.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let workspace) = again.client.phase else {
      Issue.record("the cancelled pairing took the keys along")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    await workspace.close()
  }

  /// The app is ended before each write in turn. At the next start there is one whole pairing, the old or the new.
  @Test func newKeysSurviveAnEndAtAnyStep() async throws {
    var isWhole = false
    var steps = -1
    while !isWhole {
      steps += 1
      let mac = FakeDaemon(host: "a.example.net")
      let folder = folder.appending(path: "\(steps)")
      let phone = Phone([mac], folder: folder)
      defer { clean() }
      await mac.add(thread: plainThread())
      await phone.client.start()
      let first = try await phone.pair(.first, mac)
      await mac.turn {
        $0.refusals["/canary"] = ErrorBody(code: .conflict, message: "", retryable: false)
      }
      try await first.store.enqueue(
        Mutation(kind: .other, route: "POST /canary"), id: UUID(), at: Date().millis)
      phone.vault.state.withLock { $0.changeFaces() }
      await mac.showCode()
      phone.end.after(steps)
      phone.client.beginPairing(.newKeys)
      if let pairing = phone.client.pairing {
        await pairing.scanned(mac.qr, deviceName: "Test phone")
        await pairing.answer(match: true)
      }
      isWhole = !phone.end.came
      if case .open(let workspace) = phone.client.phase { await workspace.close() }
      let again = phone.relaunched()
      await again.client.start()
      guard case .open(let workspace) = again.client.phase else {
        Issue.record("no pairing after step \(steps)")
        return
      }
      try await eventually("live after step \(steps)") { workspace.link.isLive }
      let isNew = workspace.deviceId != first.deviceId
      #expect(workspace.canApprove == isNew)
      #expect(again.vault.state.withLock { Array($0.device.keys) } == [again.identity?.keys])
      #expect(try await workspace.store.outbox().contains { $0.mutation.route == "POST /canary" })
      if isNew {
        try await eventually("the old device ends after step \(steps)") {
          await mac.seen.contains { $0.path == "/devices/\(first.deviceId)/revoke" }
        }
      }
      #expect(isNew || !isWhole)
      await workspace.close()
    }
  }

  @Test func changingTheMacSurvivesAnEndAtAnyStep() async throws {
    var isWhole = false
    var steps = -1
    while !isWhole {
      steps += 1
      let (mac, other) = (FakeDaemon(host: "a.example.net"), FakeDaemon(host: "b.example.net"))
      let folder = folder.appending(path: "\(steps)")
      let phone = Phone([mac, other], folder: folder)
      defer { clean() }
      await phone.client.start()
      let first = try await phone.pair(.first, mac)
      await first.pauseSync()
      // Refused by its own Mac it stays in the outbox, so it can be counted.
      await mac.turn {
        $0.refusals["/canary"] = ErrorBody(code: .conflict, message: "", retryable: false)
      }
      try await first.store.enqueue(
        Mutation(kind: .other, route: "POST /canary"), id: UUID(), at: Date().millis)
      phone.end.after(steps)
      await phone.client.wipe()
      if phone.client.beginPairing(.first) == .begun, let pairing = phone.client.pairing {
        await pairing.scanned(other.qr, deviceName: "Test phone")
        await pairing.answer(match: true)
      }
      isWhole = !phone.end.came
      if case .open(let workspace) = phone.client.phase { await workspace.close() }
      let again = phone.relaunched()
      await again.client.start()
      switch again.client.phase {
      case .open(let workspace):
        let isOld = again.identity?.daemonPub == mac.publicKey
        #expect(try await workspace.store.outbox().count == (isOld ? 1 : 0), "step \(steps)")
        #expect(workspace.canApprove)
        try await eventually("live") { workspace.link.isLive }
        #expect(!isOld || steps == 0)
        await workspace.close()
      case .unpaired:
        #expect(again.vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
        #expect(!FileManager.default.fileExists(atPath: folder.path))
        #expect(!isWhole)
      default: Issue.record("neither after step \(steps): \(again.client.phase)")
      }
      #expect(await !other.seen.contains { $0.path == "/canary" })
    }
  }

  /// A store that an earlier version or a restored disk left under the present name.
  @Test func anOldQueueOnDiskIsNeverOpened() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    let workspace = try await phone.pair(.first, other)
    await workspace.close()
    let place = folder.appending(path: try #require(phone.identity).pairing)
    try FileManager.default.removeItem(at: place)
    let old = try Store(StoreLocation(folder: place), of: "an earlier pairing")
    try await old.enqueue(
      Mutation(kind: .other, route: "POST /canary"), id: UUID(), at: Date().millis)
    try old.close()
    // No request goes without a greeting. What the closed app read can still arrive.
    let greeted = await other.greetings
    let again = phone.relaunched()
    await again.client.start()
    guard case .broken = again.client.phase else {
      Issue.record("it opened")
      return
    }
    #expect(await other.greetings == greeted)
    #expect(await !other.seen.contains { $0.path == "/canary" })
    await again.client.wipe()
    let fresh = try await again.pair(.first, mac)
    #expect(try await fresh.store.outbox().isEmpty)
    await isClean(mac)
  }

  @Test func aRestoredMacGetsNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let workspace = try opened(phone.client)
    // The same address, another key.
    phone.hosts.withLock { $0["a.example.net"] = other }
    let again = phone.relaunched()
    await workspace.close()
    await again.client.start()
    let locked = try opened(again.client)
    try await eventually("the person is told") { locked.link == .notVerified }
    #expect(await other.seen.isEmpty)
    #expect(try await locked.store.outbox().count == 2)
    await locked.close()
  }
}
