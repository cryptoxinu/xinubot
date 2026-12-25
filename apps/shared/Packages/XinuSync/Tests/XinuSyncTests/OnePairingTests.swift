import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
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
    try await eventually("the Mac knows how to prove itself") { await mac.continuity.count == 1 }
    await mac.turn { $0.unreachable = .hostSilent }
    let file = try await workspace.attach(
      Data("canary file".utf8), name: "c.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await workspace.say("canary words")
    await workspace.ownerState.type(unsent("canary draft"), in: thread)
    return phone
  }

  /// The other Mac is the first one from a backup: with its data, a later epoch and a new key.
  private func comesBack() async {
    let secrets = await Array(mac.continuity.values)
    await other.turn { ($0.epoch, $0.restoredSecrets) = (9, secrets) }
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
    #expect(pairing.step == .failed(.alreadyPaired))
    #expect(await other.seen.isEmpty)
    #expect(await other.greetings == 0)
    guard case .open(let workspace) = phone.client.phase else {
      Issue.record("the old pairing is gone")
      return
    }
    #expect(try await workspace.store.outbox().count == 2)
  }

  /// Rule 25a. The Mac comes back from a backup with a new key and a later epoch.
  @Test func aRestoredMacGetsThePhoneBack() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let old = try #require(try phone.identities.identity())
    let before = try phone.vault.signers(old.keys)
    await comesBack()
    let second = try await phone.pair(.afterRestore, other)
    let new = try #require(try phone.identities.identity())
    #expect(new.isBound && new.pairing != old.pairing && new.deviceId != old.deviceId)
    #expect(await other.rePair == RePair(deviceId: old.deviceId, epoch: old.epoch))
    let after = try phone.vault.signers(new.keys)
    #expect(after.device.keyId == before.device.keyId)
    #expect(after.approval != nil && after.approval?.keyId != before.approval?.keyId)
    #expect(phone.vault.state.withLock { Set($0.approval.keys) } == [new.keys])
    // The ledger came first, the talks of the old Mac are gone, and what was not sent waits for the owner.
    #expect(await other.ledgers.count == 1)
    #expect(try await second.store.thread(thread, limit: 1).thread == nil)
    try await eventually("held") {
      try await second.store.outbox().map(\.state) == [.held, .held]
    }
    #expect(
      await !other.seen.contains { $0.path.contains("messages") || $0.path.contains("revoke") })
    await second.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let third) = again.client.phase else {
      Issue.record("it does not open again")
      return
    }
    #expect(try await third.store.outbox().count == 2)
    await third.close()
  }

  /// The words "after a restore" open nothing for the Mac that this phone knows, and nothing without the digits.
  @Test func afterARestoreTheDigitsAreCompared() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let old = phone.identities.load()
    phone.client.beginPairing(.afterRestore)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    #expect(pairing.step == .failed(.alreadyPaired))
    pairing.again()
    await comesBack()
    await pairing.scanned(other.qr, deviceName: "Test phone")
    await pairing.answer(match: false)
    #expect(pairing.step == .failed(.declined))
    #expect(phone.identities.load() == old)
    #expect(phone.vault.state.withLock { $0.device.count } == 1)
    await isClean(other)
  }

  /// R-544. Without the proof nothing is said to it, nothing is handed over, and what was not sent is here to be copied.
  @Test func aMacWithoutTheProofGetsANewDevice() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    let old = try #require(phone.identity)
    let oldKey = try phone.vault.signers(old.keys).device.keyId
    // Another one was restored there, and it knows other devices.
    await other.turn { ($0.epoch, $0.restoredSecrets) = (9, [Continuity().secret]) }
    phone.client.beginPairing(.afterRestore)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(other.qr, deviceName: "Test phone")
    #expect(pairing.step == .unproven)
    #expect(await other.seen.map(\.path) == ["/pair/successor"])
    #expect(await other.seen.allSatisfy { $0.device.isEmpty })
    #expect(phone.identity == old)

    await pairing.goOnAsNewDevice()
    await pairing.answer(match: true)
    try #require(pairing.step == .done)
    guard case .open(let workspace) = phone.client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { workspace.link.isLive }
    #expect(await other.rePair == nil)
    let new = try #require(phone.identity)
    #expect(try phone.vault.signers(new.keys).device.keyId != oldKey)
    #expect(new.auditN == nil && new.knownDevices?.contains(old.deviceId) != true)
    #expect(await other.ledgers.allSatisfy(\.isEmpty))
    try await eventually("the words are kept") { workspace.kept.count == 3 }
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
    try await eventually("given") { phone.identity?.continuity?.isGiven == true }
    let first = await mac.continuity
    var identity = try #require(phone.identity)
    identity.continuity = nil
    phone.identities.save(.paired(identity))
    await workspace.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let second) = again.client.phase else {
      Issue.record("not open")
      return
    }
    // The Mac keeps the first one, and the phone does not ask for ever.
    try await eventually("said") { again.identity?.continuity?.isGiven == true }
    #expect(await mac.continuity == first)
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
    #expect(pairing.step == .failed(.alreadyPaired))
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
    #expect(await other.seen.isEmpty)
    #expect(await other.greetings == 0)
  }

  /// The journal says what comes before it is done.
  @Test func everyStepIsWrittenDownFirst() async throws {
    defer { clean() }
    let phone = phone()
    await phone.client.start()
    phone.end.forget()
    try await phone.pair(.first, mac).pauseSync()
    #expect(
      // Once it is connected, the journal also keeps what the phone knows of the Mac.
      phone.end.log.prefix(6) == [
        "unpaired", "device key", "approval key", "paired", "other keys go", "store",
      ])
    // That is written down as well, and only once.
    try await eventually("given") { phone.identity?.continuity?.isGiven == true }
    phone.end.forget()
    phone.vault.state.withLock { $0.changeFaces() }
    await mac.showCode()
    try await phone.pair(.newKeys, mac).pauseSync()
    #expect(
      phone.end.log.prefix(6) == [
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
    guard case .open(let workspace) = phone.client.phase else { return }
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
    guard case .open(let old) = phone.client.phase else { return }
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
    let seen = await other.seen.count
    let again = phone.relaunched()
    await again.client.start()
    guard case .broken = again.client.phase else {
      Issue.record("it opened")
      return
    }
    #expect(await other.seen.count == seen)
    await again.client.wipe()
    let fresh = try await again.pair(.first, mac)
    #expect(try await fresh.store.outbox().isEmpty)
    await isClean(mac)
  }

  @Test func aRestoredMacGetsNothing() async throws {
    defer { clean() }
    let phone = try await pairedWithWork()
    guard case .open(let workspace) = phone.client.phase else { return }
    // The same address, another key.
    phone.hosts.withLock { $0["a.example.net"] = other }
    let again = phone.relaunched()
    await workspace.close()
    await again.client.start()
    guard case .open(let locked) = again.client.phase else { return }
    try await eventually("the person is told") { locked.link == .notVerified }
    #expect(await other.seen.isEmpty)
    #expect(try await locked.store.outbox().count == 2)
    await locked.close()
  }
}

/// One phone whose disk outlives the app.
@MainActor
private struct Phone {
  let vault: SoftwareVault
  let identities: MemoryIdentityStore
  let mirror: BreakingVault
  let hosts: Hosts
  /// Ends the app before one of its next writes.
  let end = End()
  let notifier = TestNotifier()
  let session = TestSession()
  let client: Client

  init(_ macs: [FakeDaemon], folder: URL) {
    self.init(
      SoftwareVault(), MemoryIdentityStore(), BreakingVault(folder: folder),
      .init(Dictionary(uniqueKeysWithValues: macs.map { ($0.host, $0) })))
  }

  private init(
    _ vault: SoftwareVault, _ identities: MemoryIdentityStore, _ mirror: BreakingVault,
    _ hosts: Hosts
  ) {
    (self.vault, self.identities, self.mirror, self.hosts) = (vault, identities, mirror, hosts)
    client = Client(
      platform: Platform(
        keys: EndingKeys(inner: vault, end: end), mirror: EndingMirror(inner: mirror, end: end),
        notifier: notifier, links: TestLinks(), session: session),
      identities: EndingIdentities(inner: identities, end: end),
      transport: { place, _ in
        guard case .name(let host) = place else { return nil }
        return hosts.withLock { $0[host]?.transport }
      },
      clock: QuickClock())
  }

  /// The app was ended and starts again.
  func relaunched() -> Phone { Phone(vault, identities, mirror, hosts) }

  var identity: Identity? { try? identities.identity() }

  func pair(_ reason: PairingReason, _ mac: FakeDaemon) async throws -> Workspace {
    client.beginPairing(reason)
    let pairing = try #require(client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    try #require(pairing.step == .done)
    guard case .open(let workspace) = client.phase else { throw CancellationError() }
    try await eventually("live") { workspace.link.isLive }
    return workspace
  }
}

/// Which Mac answers under which name.
private final class Hosts: Sendable {
  private let macs: Mutex<[String: FakeDaemon]>
  init(_ macs: [String: FakeDaemon]) { self.macs = Mutex(macs) }
  func withLock<T: Sendable>(_ work: (inout [String: FakeDaemon]) -> T) -> T {
    macs.withLock { work(&$0) }
  }
}

/// A folder that cannot always be removed.
private final class BreakingVault: MirrorVault {
  let breaks = Mutex(false)
  private let inner: FolderVault
  init(folder: URL) { inner = FolderVault(folder: folder) }
  var persistent: Bool { true }
  func open(_ pairing: PairingId) -> StoreLocation { inner.open(pairing) }
  func lock() {}
  func destroy() throws {
    if breaks.withLock({ $0 }) { throw CocoaError(.fileWriteNoPermission) }
    try inner.destroy()
  }
}

/// After so many writes the process is gone, and nothing it still tries reaches the disk.
private final class End: Sendable {
  private struct Gone: Error {}
  private let left = Mutex<Int?>(nil)
  private let names = Mutex<[String]>([])
  /// The writes in their order.
  var log: [String] { names.withLock { $0 } }
  func forget() { names.withLock { $0 = [] } }
  func after(_ steps: Int) { left.withLock { $0 = steps } }
  var came: Bool { left.withLock { $0.map { $0 < 0 } ?? false } }
  func step(_ name: String) throws {
    names.withLock { $0.append(name) }
    try left.withLock {
      guard let steps = $0 else { return }
      $0 = steps - 1
      if steps <= 0 { throw Gone() }
    }
  }
}

private struct EndingKeys: KeyVault {
  let inner: SoftwareVault
  let end: End
  var biometry: Biometry { inner.biometry }
  var approvalKeyKind: String { inner.approvalKeyKind }
  func makeDeviceKey(_ ref: KeyRef) throws -> any DeviceSigner {
    try end.step("device key")
    return inner.makeDeviceKey(ref)
  }
  func keepDeviceKey(of old: KeyRef, as ref: KeyRef) throws -> any DeviceSigner {
    try end.step("device key")
    return try inner.keepDeviceKey(of: old, as: ref)
  }
  func pushKey(_ ref: KeyRef) -> (any PushKey)? { inner.pushKey(ref) }
  func makePushKey(_ ref: KeyRef) -> any PushKey { inner.makePushKey(ref) }
  func makeApprovalKey(_ ref: KeyRef) throws -> any ApprovalSigner {
    try end.step("approval key")
    return try inner.makeApprovalKey(ref)
  }
  func makeLinkKey(_ ref: KeyRef) throws -> String {
    try end.step("link key")
    return try inner.makeLinkKey(ref)
  }
  func linkSecret(_ ref: KeyRef) -> Data? { inner.linkSecret(ref) }
  func signers(_ ref: KeyRef) throws -> (
    device: any DeviceSigner, approval: (any ApprovalSigner)?
  ) { try inner.signers(ref) }
  func destroy(_ ref: KeyRef) throws {
    try end.step("these keys go")
    inner.destroy(ref)
  }
  func destroy(allBut ref: KeyRef?) throws {
    try end.step("other keys go")
    inner.destroy(allBut: ref)
  }
}

private struct EndingIdentities: IdentityStore {
  let inner: MemoryIdentityStore
  let end: End
  func load() -> PairingRecord? { inner.load() }
  func save(_ record: PairingRecord) throws {
    try end.step(record.step)
    inner.save(record)
  }
  func clear() throws {
    try end.step("nothing")
    inner.clear()
  }
}

private struct EndingMirror: MirrorVault {
  let inner: BreakingVault
  let end: End
  var persistent: Bool { true }
  func open(_ pairing: PairingId) throws -> StoreLocation {
    try end.step("store")
    return inner.open(pairing)
  }
  func lock() {}
  func destroy() throws {
    try end.step("stores go")
    try inner.destroy()
  }
}

extension PairingRecord {
  fileprivate var step: String {
    switch self {
    case .unpaired: "unpaired"
    case .paired: "paired"
    case .refreshing: "refreshing"
    case .wiping: "wiping"
    }
  }
}
