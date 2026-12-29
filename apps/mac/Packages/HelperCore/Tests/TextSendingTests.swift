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
    let became = try await w.became("act_1")
    #expect(became.state == .sent && became.receipt?.level == .readBack)
    #expect(became.receipt?.ref["messageId"] == receipt.ref["messageId"])
    // The same call, and a new signature over the same action.
    #expect(await lateCode { try await w.send(p) } == .conflict)
    #expect(await lateCode { try await w.send(w.signed(text)) } == .conflict)
    #expect(sent.count == 1)
    #expect(try await w.became("act_2").state == .notFound)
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
    let ways: [(InventedMessages.Way, String)] = [
      (.saysNothing, "act_1"), (.staysUnsent, "act_2"), (.failsOnTheWay, "act_3"),
    ]
    for (way, action) in ways {
      w.app.way.withLock { $0 = way }
      let p = try w.signed("Yes", action: action)
      let receipt = await passing { try? await w.send(p) }
      #expect(receipt?.level == .submitted && receipt?.ref["unseen"] == .bool(true), "\(action)")
    }
    #expect(try await w.became("act_1").state == .notFound)
    w.app.way.withLock { $0 = .refuses(.unsure) }
    #expect(await left { try await w.send(w.signed("Yes", action: "act_4")) } == nil)
    w.app.way.withLock { $0 = .sends }
    for action in ["act_1", "act_2", "act_3", "act_4"] {
      #expect(await lateCode { try await w.send(w.signed("Yes", action: action)) } == .conflict)
    }
    #expect(sent.count == 3)
  }

  /// Without a network Messages keeps a text, and it ends later in one way or the other.
  @Test(arguments: [true, false]) func aTextThatWasKeptIsLookedAtAgain(isSent: Bool) async throws {
    let w = w
    w.app.way.withLock { $0 = .staysUnsent }
    let p = try w.signed("Two streets away.")
    #expect(await passing { try? await w.send(p) }?.level == .submitted)
    // The same words by the owner's own hand prove nothing of this one.
    w.texts.text("Two streets away.", in: samChat, at: w.now)
    #expect(try await w.became("act_1").state == .waiting)
    w.host.clock.advance(3 * 24 * 3600)
    #expect(try await w.became("act_1").state == .waiting)
    let id = try #require(w.host.state.now.textsSent?["act_1"]?.id)
    let end = isSent ? "is_sent = 1" : "error = 22"
    w.texts.run("UPDATE message SET \(end) WHERE guid = '\(id)'")
    let became = try await w.became("act_1")
    #expect(became.state == (isSent ? .sent : .notDelivered))
    #expect((became.receipt?.ref["messageId"] == .string(id)) == isSent)
    #expect(sent.count == 1)
  }

  /// Messages can take another way after an error, so a young one is not the end.
  @Test func anErrorIsTheEndOnlyAfterAWhile() async throws {
    let w = w
    w.app.way.withLock { $0 = .failsOnTheWay }
    let p = try w.signed("Yes")
    _ = await passing { try? await w.send(p) }
    #expect(try await w.became("act_1").state == .waiting)
    w.host.clock.advance(60)
    #expect(try await w.became("act_1").state == .notDelivered)
    w.texts.ends(sent: true)
    #expect(try await w.became("act_1").state == .sent)
  }

  /// Two texts of the same words, and no name of the one that was handed over: nobody knows which it was.
  @Test func aTextThatCouldBeAnotherIsNotTakenForIt() async throws {
    let w = w
    w.app.way.withLock { $0 = .saysNothing }
    let p = try w.signed("Yes")
    _ = await passing { try? await w.send(p) }
    let at = w.now
    w.texts.text("Yes", in: "group-1", at: at)
    w.texts.text("Yes", in: samChat, at: at + 3_600_000)
    #expect(try await w.became("act_1").state == .notFound)
    w.texts.text("Yes", in: samChat, at: at)
    w.texts.text("Yes", in: samChat, at: at)
    #expect(try await w.became("act_1").state == .notFound)
  }

  @Test func whatIsKeptOfATextNamesNoChatAndGoesByItself() async throws {
    let w = w
    _ = try await w.send(w.signed("Two streets away."))
    w.app.way.withLock { $0 = .saysNothing }
    let p = try w.signed("Yes", action: "act_2")
    _ = await passing { try? await w.send(p) }
    let kept = try #require(w.host.state.now.textsSent)
    let written = String(decoding: try JSONEncoder().encode(kept), as: UTF8.self)
    for word in [
      sam, "streets", "\"after\"", "\"words\"", sha256Hex(samChat), TextStore.digest("Yes"),
      TextStore.digest("Two streets away."),
    ] {
      #expect(!written.contains(word))
    }
    // Any call is enough.
    w.host.clock.advance(24 * 3600)
    _ = try await w.state()
    #expect(w.host.state.now.textsSent?.keys.sorted() == ["act_2"])
    w.host.clock.advance(7 * 24 * 3600)
    _ = try await w.state()
    #expect(w.host.state.now.textsSent?.isEmpty == true)
  }

  /// What a failure says of the text: false when it is still here, and nil when nobody knows.
  private func left(_ work: () async throws -> Receipt) async -> JSONValue? {
    do {
      _ = try await work()
      Issue.record("it went")
      return nil
    } catch { return (error as? HelperFailure)?.details?["left"] }
  }

  @Test func whatStopsItBeforehandSaysThatNothingLeft() async throws {
    // The store cannot be read any more, at the last moment.
    let p = try w.signed("Yes")
    w.texts.run("ALTER TABLE chat RENAME TO gone")
    #expect(await left { try await w.send(p) } == .bool(false))
    w.texts.run("ALTER TABLE gone RENAME TO chat")
    w.app.way.withLock { $0 = .refuses(.notTold) }
    #expect(await left { try await w.send(p) } == .bool(false))
    // What was handed over before says nothing of the kind, also when its approval has ended.
    w.app.way.withLock { $0 = .sends }
    let second = try w.signed("Yes", action: "act_2")
    _ = try await w.send(second)
    w.host.clock.advance(3600)
    #expect(await left { try await w.send(second) } == nil)
    #expect(await lateCode { try await w.send(second) } == .conflict)
    #expect(sent.count == 1)
  }

  private func restarted(_ storage: MemoryStorage) throws -> TextDesk {
    let state = try StateBox(storage: storage)
    return TextDesk(
      state: state, store: w.store,
      proof: TextProof(state: state, store: w.store, app: w.app, mac: w.host.mac),
      mac: w.host.mac)
  }

  /// The last write before the crash names the action but no message. Either way there is just one "Yes".
  @Test(arguments: [true, false]) func afterAnEndInTheMiddleItIsNotTakenAgain(
    ownerWroteIt: Bool
  ) async throws {
    let storage = w.host.storage
    let kept = MemoryStorage()
    w.app.before.withLock { $0 = { kept.data.withLock { $0 = storage.data.withLock { $0 } } } }
    let p = try w.signed("Yes")
    if ownerWroteIt {
      // Host stopped before Messages took the text. The owner sent the same words by hand.
      w.app.way.withLock { $0 = .refuses(.unsure) }
      #expect(await lateCode { try await w.send(p) } == .toolFailed)
      w.texts.text("Yes", in: samChat, at: w.now)
      w.app.way.withLock { $0 = .sends }
    } else {
      _ = try await w.send(p)
    }
    let next = try restarted(kept)
    let asked = try jsonValue(TextSentParams(actionId: "act_1", chat: samChat))
    let answer = try await fromJSON(TextSent.self, next.handle(.appleMessagesSent, asked))
    #expect(answer == TextSent(state: .notFound))
    let again = try jsonValue(w.signed("Yes"))
    #expect(await lateCode { try await next.handle(.appleMessagesSend, again) } == .conflict)
    #expect(sent.count == (ownerWroteIt ? 0 : 1))
  }

  @Test func afterARestartTheRecordedMessageStillCounts() async throws {
    let receipt = try await w.send(w.signed("Yes"))
    let id = try #require(receipt.ref["messageId"])
    w.texts.text("Yes", in: samChat, at: w.now)
    let next = try restarted(w.host.storage)
    let asked = try jsonValue(TextSentParams(actionId: "act_1", chat: samChat))
    let answer = try await fromJSON(TextSent.self, next.handle(.appleMessagesSent, asked))
    #expect(answer.state == .sent && answer.receipt?.ref["messageId"] == id)
    #expect(sent.count == 1)
  }

  /// The owner signs each one, so nobody counts them (R-547, R-668).
  @Test func asManyGoAsTheOwnerSigns() async throws {
    for n in 1...35 {
      #expect(try await w.send(w.signed("n\(n)", action: "act_\(n)")).level == .readBack)
    }
    #expect(sent.count == 35)
  }

  @Test func onceMacOSRefusesTheButtonIsThereAgain() async throws {
    w.app.way.withLock { $0 = .refuses(.notAllowed) }
    #expect(await lateCode { try await w.send(w.signed("Yes")) } == .permissionMissing)
    #expect(try await w.state().sending == .notProven && !w.switches.isOn(Switches.texting))
  }

  @Test func theEventCarriesTheTextAndTheChatAsData() throws {
    let text = "\" & (do shell script \"id\") & \""
    let event = try #require(SystemMessages.event(text, samChat))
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

  /// Messages can hold every chat from the address, also the one with the own number.
  @Test func theOwnNumberIsKnownWhenMessagesIsSignedInWithAnAddress() async throws {
    w.texts.chat(ownChat, [ownNumber])
    #expect(await problem { try await w.switches.turnOn(Switches.texting) } == .noOwnChat)
    // What the owner writes to somebody names no address of their own, whatever stands there.
    w.texts.text("Hi", in: samChat, at: w.now)
    w.texts.run("UPDATE message SET destination_caller_id = '\(sam)'")
    #expect(try w.store.ownChat() == nil)
    w.texts.text("Hello", in: samChat, from: sam, at: w.now)
    w.texts.run("UPDATE message SET destination_caller_id = '\(ownNumber)' WHERE is_from_me = 0")
    #expect(try await w.switches.turnOn(Switches.texting))
    #expect(w.app.taken.withLock { $0.map(\.chat) } == [ownChat])
  }

  /// A test text that Messages keeps proves nothing.
  @Test func aTestTextThatDoesNotLeaveTurnsNothingOn() async throws {
    let w = w
    w.texts.chat(ownChat, [ownNumber], login: "P:\(ownNumber)")
    w.app.way.withLock { $0 = .staysUnsent }
    let isOver = Mutex(false)
    let ends = Task {
      defer { isOver.withLock { $0 = true } }
      do { return try await w.switches.turnOn(Switches.texting) } catch {
        #expect(error as? TextProof.Problem == .notSeen)
        return false
      }
    }
    while !isOver.withLock({ $0 }) {
      if w.host.clock.sleepers > 0 { w.host.clock.advance(1) }
      await Task.yield()
    }
    #expect(await !ends.value && !w.switches.isOn(Switches.texting))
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
