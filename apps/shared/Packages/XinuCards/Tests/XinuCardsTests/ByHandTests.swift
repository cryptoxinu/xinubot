import Foundation
import Testing
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuCardsTesting

/// A text that the owner sends from their own Messages (L23, `ComposeTests`; L35, rule 45).
@MainActor @Suite struct ByHandTests {
  private let host = HarnessHost()
  private let stage: Stage
  private let card = CardRecord(
    id: "crd_1", threadId: "thr_1", state: .open, createdBy: .engine,
    body: .notice(NoticeCard(code: "sample", text: "", actions: [])))

  init() { stage = Stage(host: host, catalog: Catalog([])) }

  private func gives(_ text: String, to people: [String]) {
    host.answer = .object([
      "id": .string("hnd_1"), "participants": .array(people.map(JSONValue.string)),
      "text": .string(text),
    ])
  }
  private func tap(rev: Int = 4) async {
    await stage.perform(.openInMessages(rev: rev), card: card)
    await stage.composing?.value
  }
  private func refuses(_ code: ErrorCode, _ details: JSONObject? = nil) {
    host.refusal = DaemonError.refused(
      ErrorBody(code: code, message: "internal words", retryable: false, details: details))
  }
  /// The answers of a card as they went out.
  private func answers(_ mutations: [Mutation]) -> [JSONValue?] {
    mutations.map { $0.body["answer"] }
  }

  @Test func theMacGivesTheTextOutBeforeAnythingOpens() async {
    gives("As the Mac has it.", to: ["+12125550112", "+12125550113"])
    await tap()
    #expect(host.sentNow.map(\.route) == ["POST /cards/crd_1/answer"])
    #expect(
      answers(host.sentNow) == [
        .object(["action": .string("handoff"), "rev": .integer(4)])
      ])
    #expect(
      host.composed == [
        ComposeRequest(
          participants: ["+12125550112", "+12125550113"], text: "As the Mac has it.")
      ])
    // It was shown, and that is all that anybody knows.
    #expect(host.queued.isEmpty && stage.problem == nil && stage.done == nil)
  }

  @Test func withoutTheMacNothingOpens() async {
    #expect(
      Words.disabled(.openInMessages(rev: 1), CardStatus(link: .connecting)) != nil)
    #expect(Words.disabled(.copy("x"), CardStatus(link: .connecting)) == nil)
    gives("x", to: ["+12125550112"])
    host.failure = TransportError.hostSilent
    await tap()
    host.failure = nil
    refuses(.unsupported)
    await tap()
    #expect(host.composed.isEmpty && host.queued.isEmpty && stage.problem != nil)
  }

  /// The other device has it, so this one says where it is.
  @Test func aTextThatIsOpenElsewhereIsNotOpenedTwice() async {
    host.names = ["dev_2": "Robin’s iPhone"]
    host.thisDevice = "dev_1"
    let at = { (device: String) -> JSONObject in
      ["handoff": .object(["id": .string("hnd_1"), "deviceId": .string(device)])]
    }
    for (device, place) in [
      ("dev_2", "on Robin’s iPhone"), ("dev_1", "on this \(Compat.deviceWord)"),
      ("dev_3", "on another device"),
    ] {
      refuses(.conflict, at(device))
      await tap()
      #expect(stage.problem == "This text is already open \(place).")
    }
    // The draft was changed meanwhile, and nobody has it open.
    refuses(.conflict)
    await tap()
    #expect(stage.problem == Words.problem(host.refusal ?? NoWord()))
    #expect(host.composed.isEmpty)
  }

  @Test func whatWasClosedOrFailedIsNotSent() async {
    gives("x", to: ["+12125550112"])
    let notSent = JSONValue.object([
      "action": .string("not_sent"), "handoffId": .string("hnd_1"),
    ])
    host.closes = .closed
    await tap()
    #expect(answers(host.queued) == [notSent] && stage.problem == nil)
    #expect(host.queued.first?.cardId == "crd_1")
    host.closes = .failed
    await tap()
    #expect(answers(host.queued) == [notSent, notSent])
    #expect(stage.problem == "Messages could not be opened. Nothing was sent.")
  }

  @Test func aCopiedTextSaysWhatToDo() async {
    gives("x", to: ["+12125550112"])
    host.closes = .copied
    await tap()
    #expect(stage.done?.words.contains("Paste it") == true)
    #expect(host.queued.isEmpty && stage.problem == nil)
  }

  /// The first tap tells of the copy. Only a second one names it, and only the one that was told of.
  @Test func anEarlierCopyIsNamedByASecondTap() async {
    let copy = { (id: String) in
      JSONValue.object(["id": .string(id), "state": .string("unknown"), "at": .integer(1)])
    }
    refuses(.duplicateUnresolved, ["earlier": .array([copy("act_1"), copy("hnd_0")])])
    await tap()
    #expect(stage.problem?.contains("earlier copy") == true && host.composed.isEmpty)
    host.refusal = nil
    gives("x", to: ["+12125550112"])
    await tap()
    let named = JSONValue.object([
      "action": .string("handoff"), "rev": .integer(4),
      "despite": .array([.string("act_1"), .string("hnd_0")]),
    ])
    #expect(answers(host.sentNow) == [named] && host.composed.count == 1)
    // A later one asks again.
    await tap()
    #expect(
      answers(host.sentNow).last
        == .object(["action": .string("handoff"), "rev": .integer(4)]))
  }

  @Test func changingTheDraftNeedsANewLookAtEarlierCopies() async {
    let copy: JSONValue = .object([
      "id": .string("hnd_0"), "state": .string("unknown"), "at": .integer(1),
    ])
    refuses(.duplicateUnresolved, ["earlier": .array([copy])])
    await tap()
    host.refusal = nil
    gives("Revised", to: ["+12125550112"])
    await tap(rev: 5)
    #expect(
      answers(host.sentNow).last
        == .object(["action": .string("handoff"), "rev": .integer(5)]))
    #expect(host.composed.count == 1)
  }

  // MARK: On X's own page (L44)

  private func givesPage(_ url: String?) {
    var fields: JSONObject = [
      "id": .string("hnd_1"), "participants": .array([]), "text": .string("Hello"),
    ]
    if let url { fields["url"] = .string(url) }
    host.answer = .object(fields)
  }
  private func tapOnX() async {
    await stage.perform(.openOnX(rev: 4), card: card)
    await stage.composing?.value
  }

  @Test func theMacGivesTheAddressOutBeforeXOpens() async {
    let page = "https://x.com/intent/post?text=Hello&in_reply_to=12"
    givesPage(page)
    await tapOnX()
    #expect(
      answers(host.sentNow) == [
        .object(["action": .string("handoff"), "rev": .integer(4)])
      ])
    #expect(host.browsed.map(\.absoluteString) == [page])
    #expect(host.composed.isEmpty && host.queued.isEmpty && stage.problem == nil)
  }

  /// The words of the draft are in the address, so nobody else gets them.
  @Test func noOtherAddressIsOpened() async {
    for bad in [
      nil, "http://x.com/intent/post?text=a", "https://x.com.example/intent/post?text=a",
      "https://a:@x.com/intent/post", "https://x.com:8443/intent/post", "https://x.com/home",
      "https://example.com/intent/post",
    ] {
      givesPage(bad)
      await tapOnX()
    }
    #expect(host.browsed.isEmpty && host.queued.count == 7)
    #expect(stage.problem == "X could not be opened. Nothing was posted.")
  }

  /// A second tap names an earlier text. On X no tap lets a copy in doubt go.
  @Test func aCopyInDoubtOnXIsNotNamedByASecondTap() async {
    refuses(.duplicateUnresolved, ["hold": .object(["ref": .string("act_1")])])
    await tapOnX()
    #expect(stage.problem?.contains("whether it is there") == true)
    await tapOnX()
    #expect(
      answers(host.sentNow).allSatisfy {
        $0 == .object(["action": .string("handoff"), "rev": .integer(4)])
      })
    refuses(.policyBlocked, ["why": .string("x_must_look")])
    await tapOnX()
    #expect(stage.problem == Stage.lookFirst && host.browsed.isEmpty)
    #expect(stage.problem?.contains("Review your recent posts on X") == true)
    #expect(stage.problem?.contains("Other pauses still apply") == true)
  }

  @Test func theCardIsFreeWhileMessagesIsOpen() async {
    gives("x", to: ["+12125550112"])
    await stage.perform(.openInMessages(rev: 4), card: card)
    #expect(stage.busy.isEmpty)
    await stage.composing?.value
  }
}
