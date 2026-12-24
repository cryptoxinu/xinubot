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

@MainActor
private func newClient(
  _ daemon: FakeDaemon, vault: SoftwareVault = SoftwareVault(),
  identities: MemoryIdentityStore = MemoryIdentityStore(), session: TestSession = TestSession(),
  mirror: any MirrorVault = MemoryVault(), now: @escaping @Sendable () -> Date = { Date() }
) -> Client {
  Client(
    platform: Platform(
      keys: vault, mirror: mirror, notifier: TestNotifier(), links: TestLinks(), session: session),
    identities: identities, transport: { _ in daemon.transport }, clock: QuickClock(), now: now)
}

@MainActor @Suite struct PairingTests {
  let daemon = FakeDaemon()
  let vault = SoftwareVault()
  let identities = MemoryIdentityStore()

  private func pairing(_ reason: PairingReason = .first) async throws -> (Client, Pairing) {
    let client = newClient(daemon, vault: vault, identities: identities)
    await client.start()
    client.beginPairing(reason)
    return (client, try #require(client.pairing))
  }

  @Test func noKeyCountsBeforeBothAnswers() async throws {
    await daemon.turn { $0.macSaysYes = nil }
    let (client, pairing) = try await pairing()
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    guard case .match(let digits) = pairing.step else {
      Issue.record("no digits: \(pairing.step)")
      return
    }
    #expect(digits.count == 6)
    let answer = Task { await pairing.answer(match: true) }
    try await eventually("it asks") {
      await daemon.seen.filter { $0.path == "/pair/status" }.count > 2
    }
    #expect(pairing.step == .waiting)
    #expect(try identities.identity() == nil)
    await daemon.turn { $0.macSaysYes = true }
    await answer.value
    #expect(pairing.step == .done)
    guard case .open(let workspace) = client.phase else {
      Issue.record("not open")
      return
    }
    #expect(workspace.canApprove)
    try await eventually("live") { workspace.link.isLive }
  }

  @Test func aNoOnEitherSideRemovesTheKeys() async throws {
    let (first, here) = try await pairing()
    await here.scanned(daemon.qr, deviceName: "Test phone")
    await here.answer(match: false)
    #expect(here.step == .failed(.declined))
    #expect(vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
    await daemon.turn { $0.macSaysYes = false }
    let (second, there) = try await pairing()
    await there.scanned(daemon.qr, deviceName: "Test phone")
    await there.answer(match: true)
    #expect(there.step == .failed(.declined))
    #expect(vault.state.withLock { $0.device.isEmpty && $0.approval.isEmpty })
    withExtendedLifetime((first, second)) {}
  }

  @Test func aHostWithAnotherKeyNeverSeesTheCode() async throws {
    await daemon.turn { $0.impostor = true }
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    #expect(pairing.step == .failed(.wrongKey))
    #expect(await daemon.seen.isEmpty)
  }

  @Test func aLostWordAboutTheDigitsIsNoFailure() async throws {
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    await daemon.turn { $0.loseAnswers = 1 }
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
  }

  @Test func otherTextIsNoCode() async throws {
    let (client, pairing) = try await pairing()
    defer { withExtendedLifetime(client) {} }
    await pairing.scanned("https://example.com", deviceName: "Test phone")
    #expect(pairing.step == .failed(.notACode))
    pairing.again()
    #expect(pairing.step == .scan)
  }

  @Test func newKeysKeepTheOutbox() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let first = try await device.open()
    await first.pauseSync()
    // On its way when the link was cut, so nobody knows whether the Mac has it.
    let now = Date().millis
    try await first.store.enqueue(
      Mutation(kind: .message, route: "POST /threads/x/messages"), id: UUID(), at: now)
    _ = try await first.store.nextToSend(at: now)
    try await first.store.enqueue(
      Mutation(kind: .other, route: "POST /pause"), id: UUID(), at: now)
    try await first.store.enqueue(
      Mutation(kind: .decision, route: "POST /actions/x/decision"), id: UUID(), at: now)
    let old = try device.vault.signers(device.keys)
    device.vault.state.withLock { $0.changeFaces() }
    await daemon.turn {
      $0.refusals["/pause"] = ErrorBody(
        code: .conflict, message: "", retryable: false)
    }
    device.client.beginPairing(.newKeys)
    let pairing = try #require(device.client.pairing)
    await pairing.scanned(daemon.qr, deviceName: "Test phone")
    await pairing.answer(match: true)
    #expect(pairing.step == .done)
    guard case .open(let second) = device.client.phase else { return }
    #expect(second.canApprove && second.deviceId != "dev_1")
    let keys = try #require(try device.identities.identity()).keys
    #expect(keys.pairing == device.keys.pairing && keys != device.keys)
    let new = try device.vault.signers(keys)
    #expect(new.approval?.keyId != old.approval?.keyId && new.device.keyId != old.device.keyId)
    try await eventually("the old device is revoked") {
      await daemon.seen.contains { $0.path == "/devices/dev_1/revoke" }
    }
    try await eventually("the rest is as it was") {
      try await second.store.outbox().map(\.state) == [.held, .refused, .expired]
    }
  }
}

@MainActor @Suite struct LockTests {
  @Test func aFewMinutesAwayAskForFaceID() async throws {
    let time = Mutex(Date(millis: 1_800_000_000_000))
    let clock: @Sendable () -> Date = { time.withLock { $0 } }
    let daemon = FakeDaemon(now: clock)
    let vault = SoftwareVault()
    let keys = KeyRef(with: daemon.publicKey)
    await daemon.enrol("dev_1", signPub: vault.makeDeviceKey(keys).publicKey)
    _ = try vault.makeApprovalKey(keys)
    let session = TestSession()
    let client = newClient(
      daemon, vault: vault,
      identities: MemoryIdentityStore(
        Identity(host: "h", daemonPub: daemon.publicKey, deviceId: "dev_1", epoch: 1, keys: keys)),
      session: session, now: clock)
    session.set(opens: false)
    await client.start()
    #expect(client.isLocked)
    session.set(opens: true)
    // The prompt itself takes the app out of front. Closing it must not bring the next one.
    await client.take(.inactive)
    await client.take(.active)
    #expect(client.isLocked)
    await client.take(.sleep)
    await client.take(.active)
    #expect(!client.isLocked)
    await client.take(.inactive)
    #expect(client.isCovered)
    await client.take(.sleep)
    time.withLock { $0 += 60 }
    session.set(opens: false)
    await client.take(.active)
    #expect(!client.isLocked && !client.isCovered)
    await client.take(.sleep)
    time.withLock { $0 += 301 }
    await client.take(.active)
    #expect(client.isLocked)
    session.set(opens: true)
    await client.unlock()
    await client.take(.locked)
    #expect(client.isLocked)
  }
}

@MainActor @Suite struct Approvals {
  let daemon = FakeDaemon()

  private func card(expiresIn seconds: Int = 600) throws -> CardRecord {
    let content = ActionContent(
      tool: "mail", operation: "send", bot: "sage", space: "personal", machine: "host", binding: 1,
      target: ["account": .string("acc_1")], payloadSha256: sha256Hex("Hi"))
    return CardRecord(
      id: "crd_1", threadId: thread, state: .open, createdBy: .engine,
      body: .approval(
        ApprovalCard(
          actionId: "act_1", summary: "", target: content.target, machine: "host", payload: "Hi",
          digestInput: try canonicalJson(content), expiresAt: Date().millis + seconds * 1000,
          epoch: 1, policyVersion: 1, rule: "", floor: false, earlier: [],
          choices: [.once, .never, .deny], covers: [])))
  }

  @Test func anApprovalSurvivesACutAndCountsOnce() async throws {
    await daemon.add(thread: plainThread())
    let card = try card()
    await daemon.add(card: card)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.loseAnswers = 1 }
    try await workspace.decide(verify(card), .once, reason: "Send", thread: thread, card: card.id)
    try await eventually("decided") {
      try await workspace.store.card("crd_1")?.state == .resolved
    }
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    let decided = await daemon.log.filter {
      if case .approvalResolved = $0.payload { true } else { false }
    }
    #expect(decided.count == 1)
    #expect(device.vault.state.withLock { $0.prompts.count } == 1)
  }

  @Test func aClosedFaceIDChangesNothing() async throws {
    let card = try card()
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    device.vault.state.withLock { $0.nextPrompt = .cancel }
    await #expect(throws: WorkspaceError.notSigned) {
      try await workspace.decide(verify(card), .once, reason: "", thread: nil, card: nil)
    }
    #expect(try await workspace.store.outbox().isEmpty)
  }

  @Test func withoutTheKeyTheOwnerCanStillDeny() async throws {
    await daemon.add(thread: plainThread())
    let card = try card()
    await daemon.add(card: card)
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    device.vault.state.withLock { $0.changeFaces() }
    await #expect(throws: WorkspaceError.cannotApprove) {
      try await workspace.decide(verify(card), .once, reason: "", thread: nil, card: nil)
    }
    #expect(!workspace.canApprove)
    try await workspace.deny("act_1", expiresAt: nil, thread: thread, card: card.id)
    try await eventually("denied") { try await workspace.store.card("crd_1")?.state == .resolved }
    #expect(device.vault.state.withLock { $0.prompts }.isEmpty)
  }

  @Test func aDraftIsFrozenCheckedAndShown() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    let target = SendTarget.mail(
      MailTarget(
        account: "acc_1", to: ["ana@example.com"], cc: [], bcc: [], subject: "Dinner",
        attachments: []))
    let same = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    #expect(same.differences.isEmpty)
    await daemon.turn {
      $0.alterPrepared = { $0.target["to"] = .array([.string("eve@example.com")]) }
    }
    let other = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    #expect(other.differences == [.recipients])
    await daemon.turn { $0.alterPrepared = { $0.payloadSha256 = sha256Hex("Bye") } }
    await #expect(throws: VerifyError.payloadMismatch) {
      _ = try await workspace.prepare(draft: "drf_1", rev: 2, text: "Hi", target: target)
    }
  }

  @Test func filesGoBeforeTheMessageAndHaveALimit() async throws {
    await daemon.add(thread: plainThread())
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let device = try await Device(daemon, id: "dev_1", mirror: FolderVault(folder: folder))
    let workspace = try await device.open()
    #expect(throws: WorkspaceError.tooLarge) {
      _ = try workspace.attach(
        Data(count: Workspace.largestFile + 1), name: "a", mediaType: "text/plain")
    }
    let file = try workspace.attach(Data("notes".utf8), name: "a.txt", mediaType: "text/plain")
    try await workspace.send([.attachment(file)], in: thread)
    try await eventually("sent") { await daemon.messages.count == 1 }
    let paths = await daemon.seen.filter { $0.method == "POST" }.map(\.path)
    #expect(paths == ["/blobs", "/threads/\(thread)/messages"])
  }
}

extension Client {
  var isLocked: Bool { if case .locked = phase { true } else { false } }
}
