import Foundation
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

@Suite("texts.work", .timeLimit(.minutes(1))) struct TextWorkTests {
  let w: TextWorld
  let desk: TextDesk
  init() throws {
    let w = try TextWorld()
    self.w = w
    w.texts.chat(samChat, [sam])
    desk = TextDesk(
      state: w.host.state, store: w.store, proof: w.proof, mac: w.host.mac, workEnabled: true)
  }
  private func order() -> TextWorkOrder {
    TextWorkOrder(
      orderId: "ord_1", workId: "job", revision: 1, messageId: "msg_1",
      workDigest: sha256Hex("task"), scope: .routine, bot: "primary", space: "home",
      account: "acc_1",
      binding: 1, chat: samChat, participants: [sam], group: false, purpose: "Report the score",
      exactSha256: sha256Hex("Two"), perRun: 1, perDay: 2, issuedAt: w.now,
      expiresAt: w.now + 120_000,
      epoch: 7, deviceId: w.phone.id, timeZone: "America/New_York", exactText: "Two",
      ownId: "own_1")
  }
  private func sign(_ order: TextWorkOrder) throws -> SignedTextWork {
    let body = try canonicalJson(order)
    return SignedTextWork(
      body: body, keyId: w.phone.approveId, signature: try signature(body, w.phone.approve))
  }
  private func install(_ order: TextWorkOrder) async throws -> SignedTextWork {
    let signed = try sign(order)
    _ = try await desk.handle(.appleMessagesOrder, jsonValue(signed))
    return signed
  }
  private func send(
    _ signed: SignedTextWork, _ action: String, run: String = "one",
    text: String = "Two", to: JSONObject? = nil, on host: TextDesk? = nil,
    check: @escaping @Sendable (TextWorkCheck) async throws -> Bool = { _ in true }
  ) async throws -> Receipt {
    let p = try w.signed(text, to: to)
    let params = OrderedTextParams(
      signed: signed, runId: run, actionId: action, content: p.content, payload: p.payload)
    return try fromJSON(
      Receipt.self, await (host ?? desk).sendOrdered(jsonValue(params), check: check))
  }
  @Test func offUnlessEnabled() async throws {
    let signed = try sign(order())
    #expect(
      await lateCode { try await w.desk.handle(.appleMessagesOrder, jsonValue(signed)) }
        == .unsupported)
  }
  @Test func onlyThoseWordsToThatChat() async throws {
    let signed = try await install(order())
    w.texts.chat("other", [kim])
    #expect(
      await lateCode { try await send(signed, "act_1", to: w.target("other", [kim])) }
        == .approvalMismatch)
    #expect(await lateCode { try await send(signed, "act_1", text: "Three") } == .approvalMismatch)
    #expect(w.app.taken.withLock { $0.isEmpty })
    #expect(try await send(signed, "act_1").level == .readBack)
  }
  @Test func oneUsePersistsAcrossRestartAndReinstallation() async throws {
    let body = order()
    let signed = try await install(body)
    _ = try await send(signed, "act_1")
    let state = try StateBox(storage: w.host.storage)
    let next = TextDesk(
      state: state, store: w.store, proof: w.proof, mac: w.host.mac, workEnabled: true)
    _ = try await next.handle(.appleMessagesOrder, jsonValue(signed))
    #expect(await lateCode { try await send(signed, "act_1", run: "new", on: next) } == .conflict)
    #expect(await lateCode { try await send(signed, "act_2", on: next) } == .policyBlocked)
    _ = try await send(signed, "act_2", run: "two", on: next)
    #expect(
      await lateCode { try await send(signed, "act_3", run: "three", on: next) } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.count } == 2)
  }
  @Test func onceMeansOnceAcrossRunsAndDays() async throws {
    var body = order()
    body.scope = .once
    body.workId = "one"
    body.workDigest = sha256Hex(body.purpose)
    body.perDay = 1
    #expect(await lateCode { try await install(body) } == .approvalMismatch, "a routine's id")
    body.ownId = nil
    body.exactSha256 = nil
    body.exactText = nil
    body.expiresAt = w.now + TextDesk.kept
    let signed = try await install(body)
    _ = try await send(signed, "act_1", text: "The score is three.")
    w.host.clock.advance(86_399)
    #expect(await lateCode { try await send(signed, "act_2") } == .policyBlocked)
  }
  @Test(arguments: [true, false]) func takeBackAndBrakeAreFinal(all: Bool) async throws {
    let signed = try await install(order())
    let end = EndTextWork(orderId: all ? nil : "ord_1", all: all)
    _ = try await desk.handle(.appleMessagesEndOrder, jsonValue(end))
    #expect(
      await lateCode { try await desk.handle(.appleMessagesOrder, jsonValue(signed)) }
        == .policyBlocked)
    #expect(await lateCode { try await send(signed, "act_1") } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.isEmpty })
  }
  @Test func renewalPreservesCountsAndOnlyANewRevisionChangesTerms() async throws {
    var body = order()
    let first = try await install(body)
    _ = try await send(first, "a")
    body.orderId = "ord_2"
    body.expiresAt += 60_000
    let renewed = try await install(body)
    #expect(await lateCode { try await send(renewed, "b") } == .policyBlocked)
    #expect(
      await lateCode { try await send(first, "b", run: "two", check: { _ in false }) }
        == .policyBlocked)
    body.orderId = "ord_3"
    body.purpose = "Another purpose"
    body.expiresAt += 60_000
    #expect(await lateCode { try await install(body) } == .policyBlocked)
    body.revision += 1
    _ = try await install(body)
    #expect(await lateCode { try await install(order()) } == .policyBlocked)
  }
  @Test func anEditedRoutineHasTheWholeTotalOfItsNewOrder() async throws {
    var body = order()
    body.total = 1
    let first = try await install(body)
    w.host.clock.advance(30)
    _ = try await send(first, "a")
    #expect(await lateCode { try await send(first, "b", run: "two") } == .policyBlocked)
    body.orderId = "ord_2"
    body.revision = 2
    body.workDigest = sha256Hex("edited")
    let edited = try await install(body)
    #expect(await lateCode { try await send(first, "b", run: "two") } == .policyBlocked)
    #expect(await lateCode { try await send(edited, "a", run: "two") } == .conflict)
    w.host.clock.advance(-10)
    #expect(await lateCode { try await send(edited, "b", run: "two") } == .policyBlocked)
    w.host.clock.advance(11)
    _ = try await send(edited, "b", run: "two")
    #expect(await lateCode { try await send(edited, "c", run: "three") } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.count } == 2)
  }
  @Test func aRoutineMadeAgainUnderTheSameNameIsAnotherOne() async throws {
    var body = order()
    body.total = 1
    let first = try await install(body)
    _ = try await send(first, "a")
    let end = EndTextWork(orderId: "ord_1", all: false)
    _ = try await desk.handle(.appleMessagesEndOrder, jsonValue(end))
    body.orderId = "ord_2"
    #expect(await lateCode { try await install(body) } == .policyBlocked)
    body.ownId = "own_2"
    let again = try await install(body)
    _ = try await send(again, "b", run: "two")
    #expect(await lateCode { try await send(again, "c", run: "three") } == .policyBlocked)
    #expect(await lateCode { try await install(order()) } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.count } == 2)
  }
  @Test func aRoutineSaysWhichOneItIs() async throws {
    var body = order()
    for id in [nil, "", " \n"] {
      body.ownId = id
      #expect(await lateCode { try await install(body) } == .approvalMismatch)
    }
  }
  @Test func lostRenewalReplyLeavesOneBudgetAcrossRestart() async throws {
    var body = order()
    body.total = 2
    let original = try await install(body)
    body.orderId = "ord_2"
    body.expiresAt += 60_000
    let renewal = try await install(body)
    let state = try StateBox(storage: w.host.storage)
    let next = TextDesk(
      state: state, store: w.store, proof: w.proof, mac: w.host.mac, workEnabled: true)
    // The daemon still has only the old signature. Reinstall after the reply was lost.
    _ = try await send(original, "a", on: next, check: { $0.orderId == "ord_1" })
    _ = try await next.handle(.appleMessagesOrder, jsonValue(renewal))
    #expect(await lateCode { try await send(renewal, "b", on: next) } == .policyBlocked)
    _ = try await send(renewal, "b", run: "two", on: next)
    #expect(
      await lateCode { try await send(original, "c", run: "three", on: next) } == .policyBlocked)
    #expect(
      await lateCode { try await send(renewal, "c", run: "three", on: next) } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.count } == 2)
  }
  @Test func theDeviceSignedTheseBytes() async throws {
    var body = order()
    var envelope = try sign(body)
    body.perDay += 1
    envelope.body = try canonicalJson(body)
    #expect(
      await lateCode { try await desk.handle(.appleMessagesOrder, jsonValue(envelope)) }
        == .badSignature)
  }
  @Test func aStopStillReachesTheLedgerWithMessagesOff() async throws {
    let signed = try await install(order())
    let host = try TestHost(handlers: ["apple.messages": w.desk])
    let wire = Wire(host.service)
    try await wire.greet()
    let read = try await wire.call(
      "apple.messages.search", .object(["text": .string("a"), "limit": .integer(1)]))
    #expect(read["error"]?.fields["data"]?.fields["code"] == .string("permission_missing"))
    let end = EndTextWork(orderId: "ord_1", all: false)
    let stopped = try await wire.call("apple.messages.end_order", jsonValue(end))
    await wire.close()
    #expect(stopped["result"] == .object([:]))
    #expect(await lateCode { try await send(signed, "act_1") } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.isEmpty })
  }
  @Test func theSwitchStillHasTheLastWord() async throws {
    let signed = try await install(order())
    try w.host.state.change { _ = $0.switches.remove("apple.messages") }
    #expect(await lateCode { try await send(signed, "act_1") } != nil)
    #expect(w.app.taken.withLock { $0.isEmpty })
  }
  @Test func expiryAndDeviceRemoval() async throws {
    let signed = try await install(order())
    w.host.clock.advance(120)
    #expect(await lateCode { try await send(signed, "act_1") } == .approvalExpired)
    try w.host.state.change { $0.devices[w.phone.id]?.revoked = true }
    #expect(await lateCode { try await send(signed, "act_1") } == .deviceRevoked)
  }
  @Test func aGroupNamedForAContactNeedsTheOwnersOwnHistory() async throws {
    w.texts.chat("planted", [sam, kim], group: true)
    w.texts.run("UPDATE chat SET display_name = 'Sam' WHERE guid = 'planted'")
    w.texts.text("Hello", in: "planted", from: kim, at: w.now)
    var body = order()
    body.group = true
    body.chat = "planted"
    body.participants = [sam, kim]
    let signed = try sign(body)
    #expect(
      await lateCode { try await desk.handle(.appleMessagesOrder, jsonValue(signed)) }
        == .approvalMismatch)
    w.texts.text("Hi", in: "planted", at: w.now)
    _ = try await install(body)
    _ = try await send(signed, "act_1", to: w.target("planted", [sam, kim]))
    #expect(w.app.taken.withLock { $0.count } == 1)
  }

  @Test func groupEvidenceIsRequestedAndPaged() throws {
    w.texts.chat("mine", [sam, kim], group: true)
    w.texts.run("ALTER TABLE message ADD COLUMN group_action_type INTEGER")
    w.texts.text(nil, in: "mine", at: w.now)
    w.texts.run("UPDATE message SET item_type=1, group_action_type=0")
    let old = try w.store.chats(.init(limit: 200))
    let wire = try canonicalJson(old)
    #expect(!wire.contains("ownerWrote"))
    #expect(!wire.contains("nextRow"))
    let first = try w.store.chats(.init(limit: 1, evidenceAfter: 0))
    let page = try w.store.chats(.init(limit: 2, evidenceAfter: #require(first.nextRow)))
    #expect(page.chats.first?.chat == "mine")
    #expect(page.chats.first?.ownerWrote == true)
    #expect(page.nextRow == 0)
    w.texts.run("UPDATE message SET is_from_me=0")
    #expect(try w.store.chats(.init(limit: 2, evidenceAfter: 0)).chats.last?.ownerWrote == false)
  }

  @Test func missedEndAndUnreachableDaemonHoldOnlyThisOrder() async throws {
    let signed = try await install(order())
    #expect(
      await lateCode { try await send(signed, "a", check: { q in q.orderId != "ord_1" }) }
        == .policyBlocked)
    #expect(
      await lateCode { try await send(signed, "b", check: { _ in throw CancellationError() }) }
        == .policyBlocked)
    #expect(w.app.taken.withLock { $0.isEmpty })
    var other = order()
    other.orderId = "ord_2"
    other.workId = "other"
    other.ownId = "own_2"
    let valid = try await install(other)
    _ = try await send(valid, "c", check: { q in q.orderId == "ord_2" && q.actionId == "c" })
    #expect(w.app.taken.withLock { $0.count } == 1)
  }

  @Test func clockRollbackDoesNotReopenAnEarlierWindow() async throws {
    let body = order()
    let signed = try await install(body)
    w.host.clock.advance(30)
    _ = try await send(signed, "a")
    w.host.clock.advance(-10)
    #expect(await lateCode { try await send(signed, "b", run: "two") } == .policyBlocked)
    w.host.clock.advance(11)
    _ = try await send(signed, "b", run: "two")
  }

  @Test func localDayAndLifetimeSurviveRollbackAndAnOlderDaemonCopy() async throws {
    var body = order()
    body.perDay = 1
    body.total = 2
    body.expiresAt = w.now + 5 * TextDesk.kept
    let original = try await install(body)
    _ = try await send(original, "a")
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "America/New_York"))
    let midnight = try #require(
      calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: w.host.clock.now())))
    w.host.clock.advance(midnight.timeIntervalSince(w.host.clock.now()) - 1)
    #expect(await lateCode { try await send(original, "b", run: "two") } == .policyBlocked)
    w.host.clock.advance(2)
    _ = try await send(original, "b", run: "two")
    w.host.clock.advance(-2)
    #expect(await lateCode { try await send(original, "c", run: "three") } == .policyBlocked)
    w.host.clock.advance(86401)
    let state = try StateBox(storage: w.host.storage)
    let next = TextDesk(
      state: state, store: w.store, proof: w.proof, mac: w.host.mac, workEnabled: true)
    _ = try await next.handle(.appleMessagesOrder, jsonValue(original))
    #expect(
      await lateCode { try await send(original, "c", run: "three", on: next) } == .policyBlocked)
    #expect(w.app.taken.withLock { $0.count } == 2)
  }

  @Test(arguments: [true, false]) func twoDestinationsDoNotMeanTwoToTheSamePerson(once: Bool)
    async throws
  {
    w.texts.chat("other", [kim])
    var body = order()
    body.destinations = [
      .init(account: body.account, binding: 1, chat: samChat, participants: [sam], group: false),
      .init(account: body.account, binding: 1, chat: "other", participants: [kim], group: false),
    ]
    body.perRun = 2
    if once {
      body.scope = .once
      body.ownId = nil
      body.workId = "one"
      body.workDigest = sha256Hex(body.purpose)
      body.total = 2
    }
    let signed = try await install(body)
    _ = try await send(signed, "a")
    #expect(await lateCode { try await send(signed, "b") } == .policyBlocked)
    if once {
      #expect(
        await lateCode { try await send(signed, "c", run: "two", to: w.target("other", [kim])) }
          == .policyBlocked)
    }
    _ = try await send(signed, "c", to: w.target("other", [kim]))
    #expect(w.app.taken.withLock { $0.count } == 2)
  }
}
