import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuSigning
import XinuStore
import XinuVerify

@testable import XinuSync

/// A Mac and a phone of one owner on one daemon, each with its own store and its own engine (L35, slice a). What both
/// do with unsent words and with read marks is in `OwnerStateTests`, and what may take a second in `OneSecondTests`.
@MainActor @Suite struct TwoClientTests: TwoClients {
  let daemon = FakeDaemon()

  private func approval() throws -> CardRecord {
    let content = ActionContent(
      tool: "mail", operation: "send", bot: "sage", space: "personal", machine: "host", binding: 1,
      target: ["account": .string("acc_1")], payloadSha256: sha256Hex("Hi"))
    return card(
      .approval(
        ApprovalCard(
          actionId: "act_1", summary: "", target: content.target, machine: "host", payload: "Hi",
          digestInput: try canonicalJson(content), expiresAt: Date().millis + 600_000,
          epoch: 1, policyVersion: 1, rule: "", floor: false, earlier: [],
          choices: [.once, .never, .deny], covers: [])), by: .engine)
  }

  private func sign(_ card: CardRecord, _ side: Side) async throws {
    try await side.workspace.decide(
      verify(card), .once, reason: "Send", thread: thread, card: card.id)
  }

  private func isSettled(_ side: Side) async throws -> Bool {
    let isWaiting = try await side.store.outbox().contains {
      [.queued, .sending].contains($0.state)
    }
    let state = try await side.store.card("crd_1")?.state
    return !isWaiting && state == .resolved
  }

  /// One was taken. Both devices know whose, and the other one hears that it came second. A signature that has not left
  /// by then goes without a word.
  private func oneWasFirst(_ sides: [Side], isSigned: Bool = false) async throws {
    for one in sides { try await eventually("it is settled") { try await isSettled(one) } }
    let first = try #require(await daemon.cards.first?.resolvedBy)
    for one in sides {
      let card = try await one.store.card("crd_1")
      #expect(card?.resolvedBy == first && card?.resolvedAt != nil)
      let left = try await one.store.outbox()
      let isFirst = one.workspace.deviceId == first
      #expect(isFirst ? left.isEmpty : left.count == 1 || (isSigned && left.isEmpty))
      #expect(left.allSatisfy { $0.state == .refused && $0.lastError == .conflict })
      await one.workspace.close()
    }
    let ends = await daemon.log.count {
      if case .cardUpdated(let change) = $0.payload {
        change.card.state == .resolved
      } else {
        false
      }
    }
    #expect(ends == 1)
  }

  private var decisions: [ApprovalDecision] {
    get async {
      await daemon.log.compactMap {
        if case .approvalResolved(let done) = $0.payload { done.decision } else { nil }
      }
    }
  }

  // MARK: The first answer wins (rule 24)

  @Test func twoAnswersInOneMoment() async throws {
    let (mac, phone) = try await both(question)
    async let one: Void = answer(mac, ["option": .string("Mon")])
    async let other: Void = answer(phone, ["option": .string("Tue")])
    _ = try await (one, other)
    try await oneWasFirst([mac, phone])
  }

  @Test func twoSignaturesInOneMoment() async throws {
    let card = try approval()
    let (mac, phone) = try await both(card)
    async let one: Void = sign(card, mac)
    async let other: Void = sign(card, phone)
    _ = try await (one, other)
    try await oneWasFirst([mac, phone], isSigned: true)
    #expect(await decisions == [.once])
  }

  /// The Mac signed without a line, and the phone said no meanwhile. The signature never leaves.
  @Test func aSignatureThatWaitedIsNotSentAfterTheNo() async throws {
    let card = try approval()
    let (mac, phone) = try await both(card)
    await mac.workspace.pauseSync()
    try await eventually("no line") { !mac.workspace.link.isLive }
    try await sign(card, mac)
    #expect(try await mac.store.outbox().map(\.state) == [.queued])
    try await phone.workspace.deny("act_1", expiresAt: nil, thread: thread, card: card.id)
    try await eventually("the no is taken") { await decisions == [.deny] }
    await mac.workspace.resumeSync()
    try await eventually("the Mac has it") { try await isSettled(mac) }
    #expect(try await mac.store.outbox().isEmpty)
    #expect(try await mac.store.card("crd_1")?.resolvedBy == "dev_2")
    #expect(await daemon.seen.count { $0.path.hasSuffix("/decision") } == 1)
    #expect(await decisions == [.deny])
    for one in [mac, phone] { await one.workspace.close() }
  }

  // MARK: A week asleep (rule 14)

  /// What was said and signed a week ago does not go out any more, and stays to be seen. The text that was half written
  /// here stands beside the newer one.
  @Test(arguments: [false, true]) func aMacThatSleptForAWeek(bySnapshot: Bool) async throws {
    let time = Slept()
    let daemon = FakeDaemon(now: { time.date })
    let card = try approval()
    await daemon.add(thread: plainThread())
    await daemon.add(card: card)
    let mac = try await Device(daemon, id: "dev_1", now: { time.date }).open()
    try await eventually("the card is here") { try await mac.store.card(card.id) != nil }
    await mac.pauseSync()
    try await eventually("no line") { !mac.link.isLive }
    try await mac.say("old words")
    try await mac.decide(verify(card), .once, reason: "Send", thread: thread, card: card.id)
    await mac.ownerState.type(unsent("half here"), in: thread)

    time.set(7 * 24 * 3600)
    let phone = try await Device(daemon, id: "dev_2", now: { time.date }).open()
    await phone.ownerState.type(unsent("newer there"), in: thread)
    try await eventually("the phone's text is stored") {
      await daemon.state["unsent:\(thread)"] != nil
    }
    await daemon.add(message: await botMessage("meanwhile", daemon))
    if bySnapshot { await daemon.turn { $0.oldest = $0.log.last!.seq + 1 } }

    await mac.resumeSync()
    try await eventually("it is up to date") { try await mac.texts(of: .bot) == ["meanwhile"] }
    try await eventually("both texts are here") {
      try await mac.store.composer(thread).other?.text == "newer there"
    }
    #expect(try await mac.store.composer(thread).text.text == "half here")
    try await eventually("nothing old goes") {
      try await mac.store.outbox().map(\.state) == [.expired, .expired]
    }
    #expect(await daemon.messages.map(\.role) == [.bot])
    #expect(await !daemon.seen.contains { $0.path.hasSuffix("/decision") })
    #expect(await daemon.cards.first?.state == .open)
    for one in [mac, phone] { await one.close() }
  }

  // MARK: A text that is open in Messages (rule 45)

  /// It is written down on both devices, so an app that starts again offers nothing that could send it twice.
  @Test func aTextStaysWithOneDeviceAfterARestart() async throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let target = TextTarget(
      account: "Messages", chat: "chat_1", participants: ["+12125550112"], membersDigest: "",
      attachments: [])
    await daemon.add(thread: plainThread())
    await daemon.add(
      card: card(
        .draft(
          DraftCard(
            draftId: "dft_1", rev: 3, state: .open, target: .text(target), recipients: [],
            text: "Ten minutes late.", withSignature: false, voice: "personal", voiceVersion: 1,
            voiceReason: "", language: "en", flags: [], claims: [], lint: .object([:]),
            grantMaySend: false, byHand: .messages, earlier: []))))
    let mac = try await side("dev_1")
    let phone = try await Device(daemon, id: "dev_2", mirror: FolderVault(folder: folder))
    let before = try await phone.open()
    func tap(_ fields: JSONObject) -> Mutation {
      Mutation(
        kind: .answer, route: "POST /cards/crd_1/answer", body: ["answer": .object(fields)],
        threadId: thread, cardId: "crd_1")
    }
    let open = tap(["action": .string("handoff"), "rev": .integer(3)])
    let given = try await mac.workspace.now(open)
    guard case .object(let handoff) = given, case .string(let id)? = handoff["id"] else {
      Issue.record("no hand-off: \(given)")
      return
    }
    #expect(handoff["text"] == .string("Ten minutes late."))
    #expect(handoff["participants"] == .array([.string("+12125550112")]))
    func draft(_ store: Store) async throws -> DraftCard? {
      guard case .draft(let draft)? = try await store.card("crd_1")?.body else { return nil }
      return draft
    }
    try await eventually("the phone knows") { try await draft(before.store)?.handoff?.id == id }
    await before.close()

    let after = try await phone.relaunched().open()
    #expect(try await draft(after.store)?.state == .handedOff)
    #expect(try await draft(after.store)?.handoff?.deviceId == "dev_1")
    for fields: JSONObject in [
      ["action": .string("handoff"), "rev": .integer(3)],
      ["action": .string("edit"), "rev": .integer(3), "text": .string("Other words.")],
      ["action": .string("discard"), "rev": .integer(3)],
      ["action": .string("reported_sent"), "handoffId": .string("hnd_old")],
    ] {
      do {
        try await after.now(tap(fields))
        Issue.record("it was taken: \(fields)")
      } catch DaemonError.refused(let body) {
        #expect(body.code == .conflict)
        #expect(
          body.details?["handoff"]
            == .object(["id": .string(id), "deviceId": .string("dev_1")]))
      }
    }
    #expect(await daemon.cards.first?.state == .open)
    // Any device of the owner may say how it ended.
    try await after.now(tap(["action": .string("reported_sent"), "handoffId": .string(id)]))
    try await eventually("sent on the Mac too") {
      try await draft(mac.store)?.state == .sent
    }
    #expect(try await mac.store.card("crd_1")?.state == .resolved)
    await after.close()
    await mac.workspace.close()
  }
}
