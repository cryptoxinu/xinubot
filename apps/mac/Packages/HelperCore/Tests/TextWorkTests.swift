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
      epoch: 7, deviceId: w.phone.id)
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
    text: String = "Two", to: JSONObject? = nil, on host: TextDesk? = nil
  ) async throws -> Receipt {
    let p = try w.signed(text, to: to)
    let params = OrderedTextParams(
      signed: signed, runId: run, actionId: action, content: p.content, payload: p.payload)
    return try fromJSON(
      Receipt.self, await (host ?? desk).handle(.appleMessagesSendOrdered, jsonValue(params)))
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
    body.exactSha256 = nil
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
    #expect(await lateCode { try await send(first, "b", run: "two") } == .policyBlocked)
    body.orderId = "ord_3"
    body.purpose = "Another purpose"
    body.expiresAt += 60_000
    #expect(await lateCode { try await install(body) } == .policyBlocked)
    body.revision += 1
    _ = try await install(body)
    #expect(await lateCode { try await install(order()) } == .policyBlocked)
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
}
