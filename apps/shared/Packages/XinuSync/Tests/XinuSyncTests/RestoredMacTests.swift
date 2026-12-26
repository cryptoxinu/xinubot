import CryptoKit
import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

/// The daemon came back from a backup, on this Mac or on a new one, with a key of its own.
@MainActor @Suite("successor") struct RestoredMacTests {
  let mac = FakeDaemon(host: "a.example.net")
  let new = FakeDaemon(host: "b.example.net")
  let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  private func clean() { try? FileManager.default.removeItem(at: folder) }

  /// Paired with the first Mac, which has the secret, and with things that it never took.
  private func pairedWithWork(_ folder: URL? = nil) async throws -> (Phone, Workspace) {
    if await mac.threads.isEmpty { await mac.add(thread: plainThread()) }
    let phone = Phone([mac, new], folder: folder ?? self.folder)
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    try await eventually("the talk is here") {
      try await workspace.store.thread(thread, limit: 1).thread != nil
    }
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await mac.turn { $0.unreachable = .hostSilent }
    try await workspace.say("canary words")
    await workspace.ownerState.type(unsent("canary draft"), in: thread)
    return (phone, workspace)
  }

  /// The words go to the first Mac by themselves once it answers again. One that a try left as `sending` goes too.
  private func stillWaits(
    _ workspace: Workspace, _ location: SourceLocation = #_sourceLocation
  ) async throws {
    let states = try await workspace.store.outbox().map(\.state)
    #expect(states == [.queued] || states == [.sending], sourceLocation: location)
  }

  private func scan(_ mac: FakeDaemon, _ phone: Phone) async throws -> Pairing {
    phone.client.beginPairing(.newKeys)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(mac.qr, deviceName: "Test phone")
    return pairing
  }

  @Test("the secret goes to the Mac once, and stays the same")
  func once() async throws {
    defer { clean() }
    let phone = Phone([mac], folder: folder)
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    try await eventually("it is given") { phone.identity?.gaveSecret == true }
    let keys = try #require(phone.identity).keys
    let secret = base64url(phone.vault.continuitySecret(keys))
    #expect(await mac.secrets == [workspace.deviceId: secret])
    await workspace.pauseSync()
    await workspace.resumeSync()
    try await eventually("live again") { workspace.link.isLive }
    await workspace.close()
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let second) = again.client.phase else {
      Issue.record("not open")
      return
    }
    try await eventually("live") { second.link.isLive }
    #expect(await mac.seen.count { $0.path == "/devices/continuity" } == 1)
    await second.close()
  }

  @Test("the restored Mac takes the phone back: same device key, new approval key, nothing lost")
  func back() async throws {
    defer { clean() }
    let (phone, workspace) = try await pairedWithWork()
    let (before, old) = (try #require(phone.identity), workspace.deviceId)
    let signPub = try phone.vault.signers(before.keys).device.publicKey
    let approvePub = try phone.vault.signers(before.keys).approval?.publicKey
    let link = try await workspace.store.link()
    await new.restore(from: mac.backup)
    let pairing = try await scan(new, phone)
    guard case .match = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    #expect(pairing.reason == .afterRestore)
    #expect(pairing.waiting == 1 && pairing.earlier == .quiet)
    #expect(phone.identity == before, "nothing counts before both answers")
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    try await eventually("live") { second.link.isLive }

    let now = try #require(phone.identity)
    #expect(now.daemonPub == new.publicKey && now.isBound && now.deviceId != old)
    let signers = try phone.vault.signers(now.keys)
    #expect(signers.device.publicKey == signPub)
    #expect(signers.approval != nil && signers.approval?.publicKey != approvePub)
    #expect(phone.vault.state.withLock { Array($0.device.keys) } == [now.keys])
    #expect(await new.rePairs == [RePair(deviceId: old, epoch: link.epoch)])
    #expect(await new.ledgers.count == 1, "what was removed is told before anything is read")

    let waiting = try await second.store.outbox()
    #expect(waiting.map(\.state) == [.held])
    #expect(waiting.first?.blocks.isEmpty == false)
    #expect(try await second.store.composer(thread).text.text == "canary draft")
    #expect(try await second.store.thread(thread, limit: 1).thread?.title == "Plans")
    for request in await new.seen {
      #expect(!String(decoding: request.body, as: UTF8.self).contains("canary words"))
      #expect(!request.path.contains("revoke"))
    }
    let stores = try FileManager.default.contentsOfDirectory(atPath: folder.path)
    #expect(stores == [now.pairing])

    try await second.store.resend(try #require(waiting.first).id, at: Date().millis)
    await second.engine.flush()
    try await eventually("it goes when the owner says so") {
      await new.messages.contains { $0.clientOpId == waiting.first?.id }
    }
    try await eventually("the new Mac has a secret of its own") {
      await new.secrets[now.deviceId] != nil
    }
    #expect(await new.secrets[now.deviceId] != mac.secrets[old])
    await second.close()
  }

  @Test("what came back is told right after pairing, before anything goes on")
  func readFirst() async throws {
    defer { clean() }
    let phone = Phone([mac, new], folder: folder)
    await phone.client.start()
    _ = try await phone.pair(.first, mac)
    // Its own look at the log writes down the entry too, and may come after the secret.
    try await eventually("the Mac has the secret, and the log was looked at") {
      phone.identity?.gaveSecret == true && phone.identity?.auditN != nil
    }
    var identity = try #require(phone.identity)
    identity.auditN = 20
    phone.identities.save(.paired(identity))
    await new.restore(from: mac.backup)
    let view = RestoreView(
      id: 2, kind: .restore, setAt: 1, restoredAt: 2, auditN: 13, seen: false, paused: true,
      unconfirmed: 0, lost: 0, signIn: [], grants: [], automations: [], settings: [])
    await new.cameBack(view)
    let pairing = try await scan(new, phone)
    #expect(await !new.seen.contains { $0.path == "/restore" }, "nobody asks before the yes")
    await pairing.answer(match: true)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    try await eventually("live") { second.link.isLive }
    #expect(try await second.restore() == view)
    #expect(second.entriesLost(by: view) == 7)
    await #expect(throws: DaemonError.self) {
      try await second.submit(
        .resume(OwnerResume(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")), reason: "Go on")
    }
    #expect(await new.restored?.paused == true)
    await second.close()
  }

  /// After a lost answer nobody knows whether the pause still stands: another device can have ended it.
  @Test(
    "a first Mac that still answers is named, and is paused when the page says so",
    arguments: [false, true])
  func twoMacs(isResumed: Bool) async throws {
    defer { clean() }
    await mac.add(thread: plainThread())
    let phone = Phone([mac, new], folder: folder)
    await phone.client.start()
    _ = try await phone.pair(.first, mac)
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await new.restore(from: mac.backup)
    await mac.turn { $0.lostRoutes["/pause"] = 1 }
    let pairing = try await scan(new, phone)
    try await eventually("it is named") { pairing.earlier == .answers }
    #expect(pairing.waiting == 0)
    await pairing.pauseEarlier()
    #expect(pairing.earlier == .unsure && pairing.earlier.isUnpaused)
    #expect(await mac.pauses == 1, "it took it, and nobody heard so")
    if isResumed { await mac.turn { $0.settings.isPaused = false } }
    await pairing.pauseEarlier()
    #expect(pairing.earlier == .paused)
    #expect(await mac.settings.isPaused)
    #expect(await mac.pauses == (isResumed ? 2 : 1), "one that stands already changes nothing")
    await pairing.pauseEarlier()
    #expect(await mac.seen.count { $0.path == "/pause" } == 2)
    #expect(await !new.seen.contains { $0.path == "/pause" })
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    #expect(phone.identity?.earlier == nil, "a Mac that is paused is not asked any more")
    if case .open(let second) = phone.client.phase { await second.close() }
  }

  @Test("only an earlier Mac that says no did not take the pause")
  func earlierSaysNo() async throws {
    defer { clean() }
    await mac.add(thread: plainThread())
    let phone = Phone([mac, new], folder: folder)
    await phone.client.start()
    let first = try await phone.pair(.first, mac)
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await new.restore(from: mac.backup)
    await mac.turn {
      $0.refusals["/pause"] = ErrorBody(code: .toolFailed, message: "", retryable: true)
    }
    let pairing = try await scan(new, phone)
    try await eventually("it is named") { pairing.earlier == .answers }
    await pairing.pauseEarlier()
    #expect(pairing.earlier == .notPaused)
    #expect(await mac.pauses == 0)
    await mac.turn { $0.refusals = [:] }
    await pairing.pauseEarlier()
    #expect(pairing.earlier == .paused)
    #expect(await mac.pauses == 1)
    await phone.client.endPairing()
    await first.close()
  }

  @Test("an earlier Mac that did not come up says so, and is paused once it did")
  func earlierIsDown() async throws {
    defer { clean() }
    await mac.add(thread: plainThread())
    let phone = Phone([mac, new], folder: folder)
    await phone.client.start()
    _ = try await phone.pair(.first, mac)
    try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
    await new.restore(from: mac.backup)
    await mac.turn { $0.waitsForUpdate = true }
    let pairing = try await scan(new, phone)
    try await eventually("it is named") { pairing.earlier == .answers }
    await pairing.pauseEarlier()
    #expect(pairing.earlier == .down && pairing.earlier.isUnpaused)
    await pairing.answer(match: true)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    let earlier = try #require(second.earlier, "it is not paused, so it is asked again")
    try await eventually("it is named") { earlier.state == .answers }
    await earlier.pause()
    #expect(earlier.state == .down && phone.identity?.earlier != nil)

    await mac.turn { $0.waitsForUpdate = false }
    await earlier.pause()
    #expect(earlier.state == .paused && phone.identity?.earlier == nil)
    await second.close()
  }

  /// LK-23: it slept while the other one took over, or the owner was faster than its answer.
  @Test(
    "an earlier Mac that wakes up later is named and paused after the move",
    arguments: [true, false])
  func wakesLater(isPaused: Bool) async throws {
    defer { clean() }
    let (phone, first) = try await pairedWithWork()
    let old = first.deviceId
    await new.restore(from: mac.backup)
    let pairing = try await scan(new, phone)
    #expect(pairing.earlier == .quiet)
    await pairing.answer(match: true)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    #expect(phone.identity?.earlier?.deviceId == old)
    try await eventually("live") { second.link.isLive }
    #expect(second.earlier?.state == .quiet)
    await second.close()

    await mac.turn {
      $0.unreachable = nil
      $0.lostRoutes["/pause"] = 1
    }
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let third) = again.client.phase else {
      Issue.record("not open: \(again.client.phase)")
      return
    }
    let earlier = try #require(third.earlier)
    try await eventually("it is named") { earlier.state == .answers }
    if isPaused {
      await earlier.pause()
      #expect(earlier.state == .unsure && again.identity?.earlier != nil)
      await mac.turn { $0.settings.isPaused = false }
      await earlier.pause()
      #expect(earlier.state == .paused)
      #expect(await mac.settings.isPaused, "it goes on nowhere while nobody asks it any more")
      let pauses = await mac.seen.filter { $0.path == "/pause" }
      #expect(pauses.count == 2)
      #expect(pauses.allSatisfy { $0.device == old }, "it speaks as the device that this Mac knows")
    } else {
      earlier.leaveOn()
      #expect(earlier.state == .quiet)
      #expect(await !mac.seen.contains { $0.path == "/pause" })
    }
    #expect(again.identity?.earlier == nil)
    #expect(await !mac.seen.contains { $0.path.hasSuffix("/messages") })
    await third.close()
    let last = again.relaunched()
    await last.client.start()
    guard case .open(let fourth) = last.client.phase else {
      Issue.record("not open: \(last.client.phase)")
      return
    }
    #expect(fourth.earlier == nil)
    await fourth.close()
  }

  /// The earlier Mac knows this phone by a key that new ones would have ended.
  @Test("new keys for the restored Mac leave the question to the earlier one open")
  func newKeysMeanwhile() async throws {
    defer { clean() }
    let (phone, first) = try await pairedWithWork()
    let old = first.deviceId
    await new.restore(from: mac.backup)
    let pairing = try await scan(new, phone)
    await pairing.answer(match: true)
    for _ in 0..<2 {
      let before = try #require(phone.identity)
      await new.showCode()
      let workspace = try await phone.pair(.newKeys, new)
      let now = try #require(phone.identity)
      #expect(now.keys != before.keys && now.earlier?.deviceId == old)
      #expect(workspace.earlier != nil)
      let own = try #require(now.earlier?.keys)
      let (device, approval) = phone.vault.state.withLock {
        (Set($0.device.keys), Array($0.approval.keys))
      }
      #expect(device == [now.keys, own] && approval == [now.keys])
    }
    if case .open(let workspace) = phone.client.phase { await workspace.close() }

    await mac.turn { $0.unreachable = nil }
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let last) = again.client.phase else {
      Issue.record("not open: \(again.client.phase)")
      return
    }
    let earlier = try #require(last.earlier)
    try await eventually("it is named") { earlier.state == .answers }
    await earlier.pause()
    #expect(earlier.state == .paused)
    #expect(await mac.pauses == 1)
    #expect(await mac.seen.last { $0.path == "/pause" }?.device == old)
    let now = try #require(again.identity)
    #expect(now.earlier == nil)
    #expect(again.vault.state.withLock { Array($0.device.keys) } == [now.keys])
    await last.close()
  }

  @Test("after thirty days nobody asks the earlier Mac any more")
  func forgotten() async throws {
    defer { clean() }
    let (phone, _) = try await pairedWithWork()
    await new.restore(from: mac.backup)
    _ = try await scan(new, phone)
    await phone.client.pairing?.answer(match: true)
    if case .open(let second) = phone.client.phase { await second.close() }
    #expect(phone.identity?.earlier != nil)
    phone.slept.set(31 * 24 * 60 * 60)
    let again = phone.relaunched()
    await again.client.start()
    guard case .open(let third) = again.client.phase else {
      Issue.record("not open: \(again.client.phase)")
      return
    }
    #expect(third.earlier == nil && again.identity?.earlier == nil)
    await third.close()
  }

  /// LK-22: what was written in a talk that began after the backup goes where the owner puts it, and until then no
  /// connection brings the new Mac its files.
  @Test("words of a talk that the backup lacks are kept and go into another talk")
  func youngTalk() async throws {
    defer { clean() }
    let other = "thr_01JZ0000000000000000000077"
    await mac.add(thread: plainThread())
    await mac.add(thread: plainThread(other))
    let (phone, first) = try await pairedWithWork()
    let file = try await first.attach(
      Data("canary file".utf8), name: "plan.txt", mediaType: "text/plain")
    await first.ownerState.type(
      UnsentText(text: "canary draft", ranges: [], attachments: [file]), in: thread)
    #expect(try await first.store.leftOvers().isEmpty)
    await new.restore(from: mac.backup, without: [thread])
    let pairing = try await scan(new, phone)
    await pairing.answer(match: true)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    try await eventually("live") { second.link.isLive }
    let left = try await second.store.leftOvers()
    #expect(left.map(\.text.text) == ["canary words", "canary draft"])
    for _ in 0..<2 {
      await second.pauseSync()
      await second.resumeSync()
      try await eventually("live again") { second.link.isLive }
    }
    #expect(await new.uploads == 0)
    for item in left { try await second.move(item, into: other) }
    #expect(try await second.store.leftOvers().isEmpty)
    #expect(try await second.store.composer(other).text.text == "canary draft\ncanary words")
    #expect(try await second.store.outbox().isEmpty, "nothing goes out by itself")
    #expect(await !new.seen.contains { $0.path.hasSuffix("/messages") })
    try await eventually("the words are there") {
      await new.seen.contains { $0.method == "PUT" && $0.path.contains(other) }
    }
    #expect(await !new.seen.contains { $0.method == "PUT" && $0.path.contains(thread) })
    // What was picked leaves with the message and not before (L48, rule 7).
    let moved = try await second.store.composer(other).text
    #expect(moved.attachments == [file])
    #expect(await new.uploads == 0)
    try await second.send(
      [.attachment(file), .text(TextBlock(text: moved.text, inputKind: .typed))], in: other,
      typed: moved)
    try await eventually("its file goes with it") { await new.blob(file.blob) != nil }
    try await eventually("the message is there") {
      await new.messages.contains { $0.threadId == other }
    }
    await second.close()
  }

  /// LK-25: the Mac was given a new key, or somebody put one in its place. The owner is told either way.
  @Test("another signing key of the same Mac is said before the yes")
  func newSigningKey() async throws {
    defer { clean() }
    let phone = Phone([mac, new], folder: folder)
    await phone.client.start()
    func code(_ key: P256.Signing.PrivateKey, of mac: FakeDaemon) throws -> String {
      let own = try #require(PairingCode(scanned: mac.qr))
      return try canonicalJson(
        PairingCode(
          .name(mac.host), daemonKeyHash: own.daemonKeyHash, code: own.code,
          hostSign: base64url(key.publicKey.compressedRepresentation)))
    }
    let (first, other) = (P256.Signing.PrivateKey(), P256.Signing.PrivateKey())
    for (key, isNew) in [(first, false), (first, false), (other, true)] {
      await mac.showCode()
      phone.client.beginPairing(phone.identity == nil ? .first : .newKeys)
      let pairing = try #require(phone.client.pairing)
      await pairing.scanned(try code(key, of: mac), deviceName: "Test phone")
      #expect(pairing.hasNewSigningKey == isNew)
      await pairing.answer(match: true)
      #expect(phone.identity?.hostSignPub == base64url(key.publicKey.x963Representation))
    }
    // Another Mac has a key of its own, and that is no news.
    phone.client.beginPairing(.newKeys)
    let pairing = try #require(phone.client.pairing)
    await pairing.scanned(try code(first, of: new), deviceName: "Test phone")
    #expect(pairing.step == .unproven)
    await pairing.goOnAsNewDevice()
    guard case .match = pairing.step else { throw CancellationError() }
    #expect(!pairing.hasNewSigningKey)
    await phone.client.endPairing()
    if case .open(let workspace) = phone.client.phase { await workspace.close() }
  }

  /// Which Mac answers, and why its proof is none.
  enum Stranger: CaseIterable { case noBackup, forged, replayed, tooOldToKnow, limitedToPairing }

  @Test("a Mac without the proof hears nothing of the phone", arguments: Stranger.allCases)
  func strangers(_ which: Stranger) async throws {
    defer { clean() }
    let (phone, workspace) = try await pairedWithWork()
    let before = phone.identity
    if which != .noBackup { await new.restore(from: mac.backup) }
    let refused: ErrorCode? =
      switch which {
      case .tooOldToKnow: .unsupported
      case .limitedToPairing: .unauthenticated
      case .replayed, .forged, .noBackup: nil
      }
    await new.turn {
      $0.falseProof = which == .forged ? .forged : which == .replayed ? .replayed : nil
      if let refused {
        $0.refusals["/pair/successor"] = ErrorBody(code: refused, message: "", retryable: false)
      }
    }
    let pairing = try await scan(new, phone)
    #expect(pairing.step == .unproven)
    #expect(pairing.waiting == 1 && pairing.unsent == 1, "what unpairing would take along")
    let heard = await new.seen
    #expect(heard.map(\.path) == ["/pair/successor"])
    let own = try phone.vault.signers(try #require(before).keys).device
    for request in heard {
      let body = String(decoding: request.body, as: UTF8.self)
      #expect(request.device.isEmpty)
      #expect(!body.contains(own.publicKey) && !body.contains(workspace.deviceId))
    }
    #expect(phone.identity == before)
    #expect(phone.vault.state.withLock { $0.device.count } == 1)
    try await stillWaits(workspace)
    await workspace.close()
  }

  @Test("words that were refused or came too late are named before the phone is unpaired")
  func staysBehind() async throws {
    defer { clean() }
    let (phone, workspace) = try await pairedWithWork()
    await workspace.pauseSync()
    try await workspace.say("canary words, later")
    await workspace.ownerState.type(unsent(""), in: thread)
    let items = try await workspace.store.outbox()
    try #require(items.count == 2)
    try await workspace.store.settle(items[0].id, .refused, error: .conflict)
    try await workspace.store.settle(items[1].id, .expired)
    let pairing = try await scan(new, phone)
    #expect(pairing.step == .unproven)
    #expect(pairing.waiting == 0 && pairing.unsent == 2)
    await workspace.close()
  }

  @Test("before a Mac has the secret, no other one hears even a greeting")
  func noSecretYet() async throws {
    defer { clean() }
    let phone = Phone([mac, new], folder: folder)
    await mac.turn {
      $0.refusals["/devices/continuity"] = ErrorBody(
        code: .unsupported, message: "", retryable: false)
    }
    await phone.client.start()
    let workspace = try await phone.pair(.first, mac)
    try await eventually("it was offered") {
      await mac.seen.contains { $0.path == "/devices/continuity" }
    }
    #expect(phone.identity?.gaveSecret == nil)
    let pairing = try await scan(new, phone)
    #expect(pairing.step == .unproven)
    #expect(await new.greetings == 0)
    #expect(await new.seen.isEmpty)
    await workspace.close()
  }

  @Test("a no after the proof changes nothing")
  func declined() async throws {
    defer { clean() }
    let (phone, workspace) = try await pairedWithWork()
    let before = phone.identity
    await new.restore(from: mac.backup)
    let pairing = try await scan(new, phone)
    await pairing.answer(match: false)
    #expect(pairing.step == .failed(.declined))
    #expect(phone.identity == before)
    #expect(phone.vault.state.withLock { Array($0.device.keys) } == [before?.keys])
    try await stillWaits(workspace)
    await workspace.close()
  }

  /// The app is ended before each write in turn. At the next start it belongs to one of the two Macs, whole, and what
  /// the owner wrote is there.
  @Test("an end at any step leaves one whole pairing")
  func ends() async throws {
    var isWhole = false
    var steps = -1
    while !isWhole {
      steps += 1
      let (mac, new) = (FakeDaemon(host: "a.example.net"), FakeDaemon(host: "b.example.net"))
      let folder = folder.appending(path: "\(steps)")
      defer { clean() }
      await mac.add(thread: plainThread())
      let phone = Phone([mac, new], folder: folder)
      await phone.client.start()
      let first = try await phone.pair(.first, mac)
      try await eventually("the Mac has the secret") { phone.identity?.gaveSecret == true }
      await mac.turn {
        $0.refusals["/threads"] = ErrorBody(code: .conflict, message: "", retryable: false)
      }
      // The first Mac never hears them, so they still wait when the other one takes over.
      await first.pauseSync()
      try await first.say("canary words")
      await new.restore(from: mac.backup)
      phone.end.after(steps)
      let pairing = try await scan(new, phone)
      await pairing.answer(match: true)
      isWhole = !phone.end.came
      if case .open(let workspace) = phone.client.phase { await workspace.close() }
      let again = phone.relaunched()
      await again.client.start()
      guard case .open(let workspace) = again.client.phase else {
        Issue.record("no pairing after step \(steps): \(phone.end.log)")
        return
      }
      try await eventually("live after step \(steps)") { workspace.link.isLive }
      let isNew = again.identity?.daemonPub == new.publicKey
      #expect(isNew || !isWhole)
      #expect(workspace.canApprove)
      #expect(again.vault.state.withLock { Array($0.device.keys) } == [again.identity?.keys])
      let words = try await workspace.store.outbox()
      #expect(words.count == 1, "after step \(steps)")
      #expect(!isNew || words.first?.state == .held, "after step \(steps)")
      #expect(await !new.seen.contains { $0.path.hasSuffix("/messages") })
      #expect(try FileManager.default.contentsOfDirectory(atPath: folder.path).count == 1)
      if !isNew { try await secondScan(again, new, "after step \(steps)") }
      if case .open(let last) = again.client.phase { await last.close() }
    }
    #expect(steps > 5)
  }

  /// LK-19: the Mac may have said yes already. The phone, back with the first Mac, goes on all the same.
  private func secondScan(_ phone: Phone, _ new: FakeDaemon, _ when: String) async throws {
    await new.showCode()
    let pairing = try await scan(new, phone)
    await pairing.answer(match: true)
    #expect(pairing.step == .done, "\(when)")
    guard case .open(let workspace) = phone.client.phase else {
      Issue.record("not open \(when)")
      return
    }
    try await eventually("live \(when)") { workspace.link.isLive }
    #expect(phone.identity?.daemonPub == new.publicKey && workspace.canApprove, "\(when)")
    #expect(try await workspace.store.outbox().count == 1, "\(when)")
    #expect(phone.vault.state.withLock { Array($0.device.keys) } == [phone.identity?.keys])
  }

  /// The Mac said yes and the phone never hears it.
  private func deaf(_ phone: Phone) async throws -> Pairing {
    await new.turn { $0.lostRoutes["/pair/status"] = .max }
    let pairing = try await scan(new, phone)
    let answer = Task { await pairing.answer(match: true) }
    try await eventually("it asks in vain") {
      await new.seen.count { $0.path == "/pair/status" } > 2
    }
    phone.slept.set(301)
    await answer.value
    guard case .failed = pairing.step else { throw CancellationError() }
    phone.slept.set(0)
    await new.turn { $0.lostRoutes = [:] }
    return pairing
  }

  @Test("a phone that sleeps through the last yes scans again in the same window")
  func slept() async throws {
    defer { clean() }
    let (phone, first) = try await pairedWithWork()
    let before = phone.identity
    await new.restore(from: mac.backup)
    let pairing = try await deaf(phone)
    #expect(phone.identity == before)
    try await stillWaits(first)
    await new.showCode()
    pairing.again()
    await pairing.scanned(new.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    guard case .open(let second) = phone.client.phase else {
      Issue.record("not open: \(phone.client.phase)")
      return
    }
    try await eventually("live") { second.link.isLive }
    #expect(try await second.store.outbox().map(\.state) == [.held])
    #expect(try await second.store.composer(thread).text.text == "canary draft")
    #expect(await new.rePairs.count == 2)
    await second.close()
  }

  /// The Mac started again while it asked, so what it says of this key is of the first try.
  @Test("the answer to an earlier try is not taken for this one")
  func earlierTry() async throws {
    defer { clean() }
    let (phone, workspace) = try await pairedWithWork()
    let before = phone.identity
    await new.restore(from: mac.backup)
    let pairing = try await deaf(phone)
    await new.showCode()
    await new.turn { $0.macSaysYes = nil }
    pairing.again()
    await pairing.scanned(new.qr, deviceName: "Test phone")
    let asked = await new.seen.count { $0.path == "/pair/status" }
    let answer = Task { await pairing.answer(match: true) }
    try await eventually("it waits") {
      await new.seen.count { $0.path == "/pair/status" } > asked
    }
    await new.showCode()
    await answer.value
    #expect(pairing.step == .failed(.declined))
    #expect(phone.identity == before)
    #expect(phone.vault.state.withLock { Array($0.device.keys) } == [before?.keys])
    await workspace.close()
  }
}
