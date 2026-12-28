import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The owner says for each conversation what bots may do there, and signs all of it at once.
@MainActor @Suite struct ConversationsTests {
  private typealias Choices = ConversationChoices

  private func place(_ choices: Choices?, _ id: String) throws -> Choices.Place {
    try #require(choices?.places.first { $0.id == id })
  }

  @Test func whatIsSignedStandsFirstAndNoRowMovesWhileItIsChanged() throws {
    let made = DemoConnections.conversation
    var choices = Choices([
      made("D1", "Mara", "dm", .read, false), made("C1", "#team", "public", .read, false),
      made("C2", "#Design", "private", .write, true), made("C3", "#pay", "private", .none, false),
      // Nothing can be said of these two, so nothing is offered.
      ConnectionChoice(id: "C4", title: "#old", kind: "public"),
      made("C5", "#new", "public", .unknown("listen"), false),
    ])
    #expect(choices.places.map(\.id) == ["C2", "C3", "C1", "D1"])
    #expect(choices.places(now: .write, named: "").map(\.id) == ["C2"])
    #expect(choices.places(now: .closed, named: "").map(\.id) == ["C3"])
    #expect(choices.places(now: .read, named: "").map(\.id) == ["C1", "D1"])
    #expect(choices.places(now: .read, named: " MAR ").map(\.id) == ["D1"])
    #expect(try place(choices, "C2").note == "Private · People of another company read it")
    #expect(try place(choices, "C1").note == nil)
    #expect(!choices.canGoOn)

    choices.choose(.closed, in: "C1")
    #expect(choices.places(now: .read, named: "").map(\.id) == ["C1", "D1"])
    choices.choose(.read, in: "C2")
    #expect(choices.canGoOn)
    #expect(choices.items.map(\.value) == [.null, .string("none")])
    #expect(
      choices.items.map(\.key) == ["C2", "C1"].map { "slack:acc_chat:conversation:\($0)" })
    // Whoever puts it back has changed nothing.
    choices.choose(.read, in: "C1")
    choices.choose(.write, in: "C2")
    #expect(!choices.canGoOn && choices.items.isEmpty)
  }

  @Test func noMoreGoesOnOneSheetThanCanBeSigned() {
    var choices = Choices(
      (1...21).map { DemoConnections.conversation("C\($0)", "#room-\($0)") })
    for n in 1...20 { choices.choose(.write, in: "C\(n)") }
    #expect(choices.canGoOn && !choices.isTooMuch)
    choices.choose(.write, in: "C21")
    #expect(!choices.canGoOn && choices.isTooMuch)
  }

  /// "Copy link" in Slack, the address in a browser and the link of its own app.
  @Test func aLinkOfSlackNamesItsConversation() {
    for link in [
      " https://garden.slack.com/archives/C42/p1700000000000000?thread_ts=1.2&cid=C42\n",
      "https://garden.slack.com/archives/C42", "garden.slack.com/archives/C42/",
      "https://garden.enterprise.slack.com/archives/C42",
      "https://app.slack.com/client/T1/C42",
      "https://app.slack.com/client/T1/C42/thread/C42-1.2",
      "slack://channel?team=T1&id=C42",
    ] {
      #expect(Choices.linked(link) == "C42", "\(link)")
    }
    for other in [
      "", "C42", "garden", "https://slack.example/archives/C42",
      "https://notslack.com/archives/C42", "https://garden.slack.com/archives",
      "https://garden.slack.com/archives/c042&x=1", "https://app.slack.com/client/T1",
      "http://garden.slack.com/archives/C42", "slack://open",
    ] {
      #expect(Choices.linked(other) == nil, "\(other)")
    }
  }

  @Test func onlyAListThatIsNotWholeIsSearchedInSlack() {
    let room = DemoConnections.conversation("C1", "#team-c42")
    let choices = Choices([room], incomplete: true)
    #expect(choices.search(for: " garden\n") == "garden")
    #expect(choices.search(for: "g") == nil && choices.search(for: " ") == nil)
    #expect(choices.search(for: "C42") == "C42" && choices.search(for: "C1") == nil)
    #expect(choices.search(for: "https://garden.slack.com/archives/C42") == "C42")
    #expect(choices.search(for: "garden.slack.com/archives/C1") == nil)
    #expect(choices.search(for: String(repeating: "a", count: 200))?.count == 80)
    let whole = Choices([room])
    #expect(whole.search(for: "garden") == nil)
    #expect(whole.places(now: .read, named: "garden.slack.com/archives/C1/p1").map(\.id) == ["C1"])
    // A link means one conversation, and not another whose name holds its id.
    #expect(whole.places(now: .read, named: "garden.slack.com/archives/C42").isEmpty)

    #expect(whole.isAnswered("garden", by: nil))
    #expect(!choices.isAnswered("garden", by: nil) && !choices.isAnswered("garden", by: "gar"))
    #expect(choices.isAnswered(" garden", by: "garden"))
  }

  @Test func aPersonIsFoundWithAnAtBeforeTheName() {
    let dana = DemoConnections.conversation("D7", "Dana Reyes", "dm")
    let choices = Choices([dana, DemoConnections.conversation("C1", "#garden")], incomplete: true)
    for words in ["@dana", " @Dana Reyes ", "dana"] {
      #expect(choices.places(now: .read, named: words).map(\.id) == ["D7"], "\(words)")
    }
    #expect(choices.search(for: "@dana") == "dana" && choices.search(for: "@d") == nil)
    #expect(choices.isAnswered("@dana", by: "dana"))
  }

  /// "No conversation has this name" would be untrue where the Mac has not gone through all of them.
  @Test func aSearchThatIsCutOffSaysSo() async throws {
    let scene = try await partialScene(isCut: true)
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    await flow.lookAtConversations()
    await flow.search("zoo garden", after: .zero)
    #expect(flow.searched == "zoo garden" && flow.isSearchCut)
    await flow.search("z", after: .zero)
    #expect(!flow.isSearchCut)
  }

  @Test func theOneThatIsMeantStaysAboveTheRowLimitWithoutLosingTitleMatches() {
    let rooms = (1...41).map { DemoConnections.conversation("C\($0)", "#c99-\($0)") }
    var choices = Choices(rooms + [DemoConnections.conversation("C99", "#zoo")], incomplete: true)
    let matches = choices.places(now: .read, named: " c99 ")
    #expect(matches.first?.id == "C99")
    #expect(matches.dropFirst().map(\.id) == choices.places(now: .read, named: "c99-").map(\.id))
    #expect(matches.count == 42 && choices.places.last?.id == "C99")
    choices.add(Choices([DemoConnections.conversation("C100", "#C99")]).places)
    #expect(choices.places(now: .read, named: "#c99").first?.id == "C100")
  }

  private let list = "/accounts?choices=\(DemoConnections.chat)"
  private let lookup = "/accounts?choices=\(DemoConnections.chat)&conversation=zoo%20garden"

  private func partialScene(isCut: Bool = false) async throws -> ConnectionsScene {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    var answer = try #require(scene.model.answer)
    answer.choicesIncomplete = true
    answer.choices = [DemoConnections.conversation("C1", "#team-c42")]
    let partial = try JSONEncoder().encode(answer)
    answer.choicesIncomplete = isCut ? true : nil
    answer.choices = [DemoConnections.conversation("C42", "#zoo garden")]
    let exact = try JSONEncoder().encode(answer)
    await scene.demo.daemon.turn { [list, lookup] daemon in
      let beside = daemon.beside
      daemon.beside = { method, path, body in
        if method == "GET", path == list { return partial }
        if method == "GET", path == lookup { return exact }
        return try beside?(method, path, body)
      }
    }
    return scene
  }

  @Test func aSearchKeepsAnEditMadeWhileSlackAnswers() async throws {
    let scene = try await partialScene()
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    await flow.lookAtConversations()
    await scene.demo.daemon.turn { [lookup] daemon in
      daemon.refusals[lookup] = ErrorBody(code: .providerError, message: "", retryable: false)
    }
    await flow.search(" zoo garden", after: .zero)
    #expect(flow.searchProblem != nil && flow.searched == nil && !flow.isSearching)
    await scene.demo.daemon.turn { [lookup] daemon in
      daemon.refusals[lookup] = nil
      daemon.holdsAnswer = lookup
    }
    let search = Task { await flow.search("zoo garden ", after: .zero) }
    try await eventually("Slack has the answer") { await scene.demo.daemon.waiting == 1 }
    #expect(flow.isSearching && flow.searchProblem == nil)
    flow.conversations?.choose(.closed, in: "C1")
    await scene.demo.daemon.letGo()
    await search.value

    let choices = try #require(flow.conversations)
    #expect(!flow.isSearching && choices.isAnswered("zoo garden", by: flow.searched))
    #expect(choices.places(now: .read, named: "zoo garden").map(\.id) == ["C42"])
    #expect(choices.places(now: .read, named: "https://x.slack.com/archives/C42").count == 1)
    #expect(choices.items.map(\.key) == ["slack:acc_chat:conversation:C1"])
    #expect(choices.items.map(\.value) == [.string("none")])
  }

  /// Slack answers one question for a word that is typed in one go, and the answer to an earlier word is for nobody.
  @Test func onlyTheLastWordsAreSearched() async throws {
    let scene = try await partialScene()
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    await flow.lookAtConversations()
    let first = Task { await flow.search("zoo gar", after: .seconds(600)) }
    try await eventually("it waits for the next letter") { flow.isSearching }
    let last = Task { await flow.search("zoo garden", after: .zero) }
    await last.value
    #expect(flow.searched == "zoo garden" && !flow.isSearching)
    first.cancel()
    await first.value
    #expect(flow.searched == "zoo garden" && flow.searchProblem == nil)
    let asked = await scene.demo.daemon.seen.map(\.path).filter { $0.contains("&conversation=") }
    #expect(asked == [lookup])

    await flow.search("z", after: .zero)
    #expect(flow.searched == nil && !flow.isSearching)
  }

  enum Earlier: CaseIterable { case list, lookup, failedList, failedLookup }

  @Test(arguments: Earlier.allCases, [false, true])
  func onlyTheCurrentVisitMayChangeTheChoices(earlier: Earlier, changeAccount: Bool) async throws {
    let scene = try await partialScene()
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    let daemon = scene.demo.daemon
    let searching = earlier == .lookup || earlier == .failedLookup
    let fails = earlier == .failedList || earlier == .failedLookup
    let path = searching ? lookup : list
    if searching { await flow.lookAtConversations() }
    await daemon.turn {
      if fails { $0.holds = path } else { $0.holdsAnswer = path }
    }
    let old = Task {
      if searching {
        await flow.search("zoo garden", after: .zero)
      } else {
        await flow.lookAtConversations()
      }
    }
    try await eventually("the first visit is waiting for Slack") { await daemon.waiting == 1 }
    await daemon.turn {
      $0.holds = nil
      $0.holdsAnswer = nil
    }

    flow.show(.detail)
    if changeAccount {
      scene.demo.connections.turn {
        $0.conversations["acc_second"] = [
          ConnectionChoice(
            id: "C1", title: "#second", kind: "public", access: .read,
            setting: "slack:acc_second:conversation:C1")
        ]
      }
      flow.show(account: "acc_second")
    }
    await flow.lookAtConversations()
    flow.conversations?.choose(.closed, in: "C1")
    let current = flow.conversations
    #expect(current?.canGoOn == true)
    let account = changeAccount ? "acc_second" : DemoConnections.chat
    #expect(current?.items.first?.key == "slack:\(account):conversation:C1")
    if fails {
      await daemon.turn {
        $0.refusals[path] = ErrorBody(code: .providerError, message: "", retryable: false)
      }
    }
    await daemon.letGo()
    await old.value
    #expect(flow.conversations == current)
    #expect(flow.missing == nil && flow.searchProblem == nil && flow.searched == nil)
  }

  @Test func slackLoadsChoicesOnlyWhenConversationsOpens() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    let path = "/accounts?choices=\(DemoConnections.chat)"
    await flow.readChats()
    #expect(await scene.demo.daemon.seen.filter { $0.path == path }.isEmpty)
    await flow.lookAtConversations()
    #expect(await scene.demo.daemon.seen.filter { $0.path == path }.count == 1)
    #expect(flow.conversations?.places.count == 9)
  }

  @Test func whatIsChosenCountsOnceItIsSigned() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    #expect(flow.row?.hasConversations == true && flow.name == "Slack")
    await flow.lookAtConversations()
    #expect(flow.page == .conversations && flow.missing == nil)
    #expect(try place(flow.conversations, "C1").access == .read)
    flow.conversations?.choose(.closed, in: "C1")
    flow.conversations?.choose(.write, in: "D1")
    await flow.signConversations()
    #expect(flow.isDone)
    let now = { (id: String) in
      scene.demo.connections.turn { state in
        state.conversations[DemoConnections.chat]?.first { $0.id == id }?.access
      }
    }
    #expect(now("C1") == .read, "nothing counts before it is signed")

    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    let model = SigningModel(try #require(scene.stage.signing), workspace: scene.workspace) {}
    await model.load()
    scene.stage.endSigning()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.isDone)
    #expect(now("C1") == ConnectionChoice.Access.none && now("D1") == .write)

    let again = scene.flow(.detail, id: DemoConnections.chat)
    await again.lookAtConversations()
    #expect(try place(again.conversations, "C1").given == .closed)
  }

  /// The page stays, so that one tap asks once more, and no sign-in begins of it.
  @Test func withoutAnAnswerThePageSaysSoAndAsksAgain() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat)
    let path = "/accounts?choices=\(DemoConnections.chat)"
    await scene.demo.daemon.turn {
      $0.refusals[path] = ErrorBody(code: .providerError, message: "", retryable: true)
    }
    await flow.lookAtConversations()
    #expect(flow.page == .conversations && flow.conversations == nil && flow.missing != nil)
    await scene.demo.daemon.turn { $0.refusals[path] = nil }
    await flow.lookAtConversations()
    #expect(flow.missing == nil && flow.conversations?.places.count == 9)
  }
}
