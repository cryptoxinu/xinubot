import AppKit
import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

@Suite("texts.send", .timeLimit(.minutes(1))) struct TextSendingTests {
  let w: TextWorld
  init() throws {
    w = try TextWorld()
    w.texts.chat(samChat, [sam])
    w.texts.chat("group-1", [sam, kim], group: true)
    w.texts.text("Six?", in: samChat, from: sam, at: w.now - 60_000)
  }
  private var sent: [String] { w.app.taken.withLock { $0.map(\.text) } }

  /// Time goes by while the store is watched for a text that does not come.
  private func passing<T: Sendable>(_ work: @escaping @Sendable () async -> T) async -> T {
    let isOver = Mutex(false)
    let task = Task {
      defer { isOver.withLock { $0 = true } }
      return await work()
    }
    while !isOver.withLock({ $0 }) {
      if w.host.clock.sleepers > 0 { w.host.clock.advance(1) }
      await Task.yield()
    }
    return await task.value
  }

  @Test func aSignedTextGoesOnceExactlyAsItIsWritten() async throws {
    let text = "I'm late \"15 min\"\nend tell\n👋 -- ' OR 1"
    let p = try w.signed(text)
    let receipt = try await w.send(p)
    #expect(receipt.level == .readBack && receipt.ref["chat"] == .string(samChat))
    #expect(sent == [text])
    #expect(try await w.kept("act_1") == receipt)
    // The same call, and a new signature over the same action.
    #expect(await lateCode { try await w.send(p) } == .conflict)
    #expect(await lateCode { try await w.send(w.signed(text)) } == .conflict)
    #expect(sent.count == 1)
    #expect(try await w.kept("act_2") == nil)
  }

  @Test func whatWasNotSignedDoesNotGo() async throws {
    var other = try w.signed("Yes")
    other = SignedParams(
      content: other.content, payload: Data("Yes ".utf8).base64EncodedString(),
      authority: other.authority)
    let grant = try w.signed("Yes", kind: .grant)
    var elsewhere = try w.signed("Yes")
    elsewhere.content.target = w.target("group-1", [sam, kim])
    for p in [other, grant, elsewhere] {
      let refused = await lateCode { try await w.send(p) }
      #expect(refused != nil && refused != .toolFailed)
    }
    #expect(sent.isEmpty)
  }

  @Test func somebodyWhoCameIntoTheChatStopsIt() async throws {
    let p = try w.signed("Yes", to: w.target("group-1", [sam, kim]))
    w.texts.join("group-1", "+12125550103")
    #expect(await lateCode { try await w.send(p) } == .approvalMismatch)
    let gone = try w.signed("Yes", action: "act_2", to: w.target("nobody", [sam]))
    #expect(await lateCode { try await w.send(gone) } == .notFound)
    #expect(sent.isEmpty)
  }

  @Test func withoutARightOrProofNothingLeavesAndTheSignatureIsNotUsed() async throws {
    let p = try w.signed("Yes")
    w.host.mac.lock()
    #expect(await lateCode { try await w.send(p) } == .hostLocked)
    #expect(try await w.state().sending == .hostLocked)
    w.host.mac.lock(false)
    try w.host.state.change { $0.textsProvenOn = "an older one" }
    #expect(await lateCode { try await w.send(p) } == .unsupported)
    #expect(try await w.state().sending == .notProven)
    try w.host.state.change { $0.switches.remove(Switches.texting) }
    #expect(await lateCode { try await w.send(p) } == .permissionMissing)
    #expect(try await w.state().sending == .switchedOff)
    #expect(sent.isEmpty)
    try w.host.state.change {
      $0.switches.insert(Switches.texting)
      $0.textsProvenOn = "test"
    }
    #expect(try await w.send(p).level == .readBack)
  }

  @Test func whenNobodyKnowsItSaysSoAndNeverSendsAgain() async throws {
    let w = w
    w.app.way.withLock { $0 = .saysNothing }
    let first = try w.signed("Yes")
    #expect(await passing { try? await w.send(first) }?.level == .submitted)
    #expect(try await w.kept("act_1") == nil)
    w.app.way.withLock { $0 = .failsOnTheWay }
    let second = try w.signed("Yes", action: "act_2")
    #expect(await passing { await lateCode { try await w.send(second) } } == .toolFailed)
    w.app.way.withLock { $0 = .refuses(.unsure) }
    #expect(await lateCode { try await w.send(w.signed("Yes", action: "act_3")) } == .toolFailed)
    w.app.way.withLock { $0 = .sends }
    for action in ["act_1", "act_2", "act_3"] {
      #expect(await lateCode { try await w.send(w.signed("Yes", action: action)) } == .conflict)
    }
    #expect(sent.count == 2)
  }

  /// Xinu Host ended between the note and the answer of Messages. The next one takes the same action no more.
  @Test func afterAnEndInTheMiddleItIsNotTakenAgain() async throws {
    let storage = w.host.storage
    let there = Mutex<Data?>(nil)
    w.app.before.withLock { $0 = { there.withLock { $0 = storage.data.withLock { $0 } } } }
    let p = try w.signed("Yes")
    _ = try await w.send(p)
    let kept = MemoryStorage()
    kept.data.withLock { $0 = there.withLock { $0 } }
    let next = TextDesk(
      state: try StateBox(storage: kept), store: w.store,
      proof: TextProof(
        state: try StateBox(storage: kept), store: w.store, app: w.app, mac: w.host.mac),
      mac: w.host.mac)
    let again = try jsonValue(w.signed("Yes"))
    #expect(await lateCode { try await next.handle(.appleMessagesSend, again) } == .conflict)
    let asked = try jsonValue(TextSentParams(actionId: "act_1"))
    #expect(
      try await fromJSON(TextSent.self, next.handle(.appleMessagesSent, asked)).receipt == nil)
    #expect(sent.count == 1)
  }

  @Test func tooManyToOneChatWaitForTheOwnersOwnHand() async throws {
    for n in 1...TextDesk.mostAnHour {
      _ = try await w.send(w.signed("n\(n)", action: "act_\(n)"))
    }
    #expect(
      await lateCode { try await w.send(w.signed("more", action: "act_9")) } == .policyBlocked)
    let other = try w.signed("n1", action: "act_10", to: w.target("group-1", [sam, kim]))
    #expect(try await w.send(other).level == .readBack)
    w.host.clock.advance(3700)
    try w.host.state.change { $0.epoch = 7 }
    #expect(try await w.send(w.signed("later", action: "act_11")).level == .readBack)
  }

  @Test func onceMacOSRefusesTheButtonIsThereAgain() async throws {
    w.app.way.withLock { $0 = .refuses(.notAllowed) }
    #expect(await lateCode { try await w.send(w.signed("Yes")) } == .permissionMissing)
    #expect(try await w.state().sending == .notProven && !w.switches.isOn(Switches.texting))
  }

  @Test func theEventCarriesTheTextAndTheChatAsData() throws {
    let text = "\" & (do shell script \"id\") & \""
    let event = SystemMessages.event(text, samChat)
    #expect(event.paramDescriptor(forKeyword: AEKeyword(keyDirectObject))?.stringValue == text)
    let to = "TO  ".utf8.reduce(0) { $0 << 8 | AEKeyword($1) }
    let place = try #require(event.paramDescriptor(forKeyword: to))
    #expect(place.descriptorType == DescType(typeObjectSpecifier))
    #expect(place.forKeyword(AEKeyword(keyAEKeyData))?.stringValue == samChat)
    #expect(SystemMessages.fault(-1743) == .notAllowed && SystemMessages.fault(-1728) == .noChat)
    #expect(SystemMessages.fault(-1712) == .unsure && SystemMessages.fault(-10000) == .unsure)
  }
}

@Suite("texts.proof", .timeLimit(.minutes(1))) struct TextProofTests {
  let w: TextWorld
  init() throws {
    w = try TextWorld(isOn: false)
    w.texts.chat(samChat, [sam])
  }
  private func problem(_ work: () async throws -> Bool) async -> TextProof.Problem? {
    do {
      _ = try await work()
      return nil
    } catch { return error as? TextProof.Problem }
  }

  @Test func sendingIsTurnedOnByATextToOneself() async throws {
    #expect(await problem { try await w.switches.turnOn(Switches.texting) } == .noOwnChat)
    w.texts.chat(ownChat, [ownNumber], login: "P:\(ownNumber)")
    w.app.allowed.withLock { $0 = false }
    #expect(await problem { try await w.switches.turnOn(Switches.texting) } == .notAllowed)
    #expect(w.app.taken.withLock { $0.isEmpty } && !w.switches.isOn(Switches.texting))
    w.app.allowed.withLock { $0 = true }
    #expect(try await w.switches.turnOn(Switches.texting))
    #expect(w.app.taken.withLock { $0.map(\.chat) } == [ownChat])
    #expect(w.switches.isOn(Switches.texting))
    #expect(try await w.state() == TextState(reading: .ok, sending: .ok))
  }

  @Test func aNoOfTheOwnerSendsNothing() async throws {
    w.texts.chat(ownChat, [ownNumber], login: "P:\(ownNumber)")
    w.host.prompts.says { false }
    #expect(try await !w.switches.turnOn(Switches.texting))
    #expect(w.app.taken.withLock { $0.isEmpty })
  }

  @Test func withoutTheRightToReadNothingIsTried() async throws {
    try w.host.state.change { $0.switches = [] }
    #expect(await problem { try await w.switches.turnOn(Switches.texting) } == .cannotRead)
  }
}
