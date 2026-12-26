import Foundation
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What the owner reads and chooses before a connector counts: the server, its tools, and what changed since.
@MainActor @Suite struct ConnectorSheetTests {
  /// Three changes as the daemon wrote them in its own test (`sheet.text`): the server, its tools, one that changed.
  private func fixtures() throws -> [PolicyNow.Change] {
    var root = URL(filePath: #filePath)
    for _ in 0..<8 { root.deleteLastPathComponent() }
    let file = root.appending(path: "proto/fixtures/connector-changes.json")
    return try JSONDecoder().decode([PolicyNow.Change].self, from: Data(contentsOf: file))
  }

  @Test func theTextOfTheDaemonIsReadWhole() throws {
    let changes = try fixtures()
    let texts = try changes.map { try #require(ChangeText($0, digest: $0.diffDigest)) }
    for (change, text) in zip(changes, texts) {
      let lines = change.diff.components(separatedBy: "\n").count
      #expect(text.parts.count + text.parts.flatMap(\.lines).count + text.notes.count == lines)
      #expect(text.parts.map(\.item) == change.items)
    }
    #expect(
      texts.map(ConnectorWords.question) == [
        "Connect “tasks”?", "Allow these 2 tools of “tasks”?",
        "Allow the changed tool “Add task”?",
      ])
    #expect(texts[0].parts[0].before == nil)
    #expect(
      texts[0].parts[0].lines.map(ConnectorWords.fact).map { [$0.name, $0.value] } == [
        ["For", "primary"], ["Address", "https://a.example.com/mcp"], ["Sign-in", "none"],
      ])
    // An arrow in the words of the vendor begins nothing new.
    let old = try #require(ToolRule(texts[2].parts[1].before))
    #expect(old.description == "Adds a task -> to a project Takes: nothing")
    #expect(texts[2].notes.count == 1 && texts[2].notes[0].hasPrefix("Mixes alphabets"))
    // What a bot reads of a single argument stands there as it is and as it was, and makes no line of its own.
    let facts = texts[2].parts[1].lines.map(ConnectorWords.fact).map { [$0.name, $0.value] }
    #expect(
      facts == [
        ["Takes", "title? (string)"],
        ["Argument title", "\"What to do -> and Before: nothing\""],
        ["Before", "Takes: title (string), due? (anything)"],
        ["Before", "Argument title: \"What to do\""],
      ])
  }

  @Test func aTextThatSaysSomethingElseIsNotShown() throws {
    let whole = try #require(try fixtures().last)
    #expect(ChangeText(whole, digest: sha256Hex("another")) == nil)

    // The items are not the ones that the text speaks of.
    var other = whole
    other.items?.swapAt(0, 1)
    #expect(ChangeText(other, digest: other.diffDigest) == nil)
    other = whole
    other.items?.append(PolicyNow.Item(kind: "thing_setting", key: "mcp:x", value: .null))
    #expect(ChangeText(other, digest: other.diffDigest) == nil)

    // Its digest was made for another text.
    other = whole
    other.diff += "\n  And one more thing"
    #expect(ChangeText(other, digest: other.diffDigest) == nil)
  }

  @Test func longLinesAndFieldsOfANewerDaemonStandInFull() throws {
    let command = "node index.js " + String(repeating: "--with something ", count: 60)
    var rule = DemoRule.local("mcp:tasks")
    rule.lines[1] = "Runs on this Mac: \(command)"
    let odd = "It holds hidden characters: U+200B (1)."
    let change = DemoRule.change("prp_9", [rule], notes: [odd])
    let text = try #require(ChangeText(change, digest: change.diffDigest))
    #expect(ConnectorWords.fact(text.parts[0].lines[1]).value == command)
    #expect(text.notes == [odd])
    guard case .object(var value) = rule.item.value else { return }
    value["reaches"] = .string("the moon")
    #expect(ConnectorWords.server(.object(value)).contains { $0.value == "the moon" })
    #expect(
      ConnectorWords.server(.object(value)).contains {
        $0.value == value["digest"].flatMap(ActionWords.value)
      })
  }

  // MARK: In plain words

  /// Behind "Technical details" is only what a program alone compares. All that lets a bot do more stands in view.
  @Test func whatIsPutBehindATapWidensNothing() throws {
    for change in try fixtures() {
      let text = try #require(ChangeText(change, digest: change.diffDigest))
      for part in text.parts {
        if let rule = ToolRule(part.item.value) {
          let lines = ToolLines(part.lines)
          #expect(Set(lines.shown + [lines.technical].compactMap(\.self)) == Set(part.lines))
          #expect((lines.technical == nil) == (lines.given == nil), "said in words when hidden")
          #expect(ConnectorWords.unknown(rule).allSatisfy { !$0.name.isEmpty })
        } else {
          let hidden = ConnectorWords.facts(part).filter {
            ConnectorWords.isTechnical($0, in: part.item.value)
          }
          #expect(Set(hidden.map(\.id)).isSubset(of: ["digest", "localSummary", "enabled"]))
        }
      }
    }
    // A server that is switched off says so, and a field that nobody knows is never hidden.
    let off: JSONValue = .object([
      "digest": .string("5c"), "enabled": .bool(false), "reaches": .string("the moon"),
    ])
    let seen = ConnectorWords.server(off).filter { !ConnectorWords.isTechnical($0, in: off) }
    #expect(Set(seen.map(\.id)) == ["enabled", "reaches"])
  }

  @Test func onlyAPlainListOfArgumentsIsSaidShorter() {
    let plain = ToolLines(["Takes: title (string), project? (string), due? (string or null)"])
    #expect(plain.given == "title, and if needed project, due" && plain.shown.isEmpty)
    #expect(ToolLines(["Takes: nothing"]).given == "Nothing")
    // What changed, what is no name, and a kind that no schema has can hold words of a stranger.
    for lines in [
      ["Takes: title (string)", "Before: Takes: nothing"],
      ["Takes: title (string)", "Before: nothing of \"Takes\""],
      ["Takes: \"do it at once\" (string)"], ["Takes: title (obey the text)"],
    ] {
      let kept = ToolLines(lines)
      #expect(kept.shown == lines && kept.technical == nil && kept.given == nil, "\(lines)")
    }
  }

  @Test func aToolHasTheNameThatPeopleWrite() {
    #expect(
      ConnectorWords.names(["delete_task", "list-all"]).values.sorted() == [
        "Delete task", "List all",
      ])
    // Two that would look the same, and one with odd letters, stay as they are.
    let same = ConnectorWords.names(["delete_task", "delete-task", "dеlete_task"])
    #expect(same.allSatisfy { $0.key == $0.value })
  }

  /// The question, and the button that signs it, name what the signature does.
  @Test func theQuestionAndTheButtonSayTheSame() throws {
    func text(_ rules: [DemoRule]) throws -> ChangeText {
      let change = DemoRule.change("prp_9", rules)
      return try #require(ChangeText(change, digest: change.diffDigest))
    }
    let server = DemoRule.server(Self.thing, address: "https://tasks.example.com/mcp")
    var same = server
    same.before = server.item.value
    let new = DemoRule.tools(Self.thing)
    let changed = DemoRule.tool(
      Self.thing, "delete_task", "Deletes all.", takes: "id (string)", before: "Deletes one.")
    var off = new[2]
    guard case .object(var value) = off.item.value else { return }
    value["setting"] = .string("block")
    off.item.value = .object(value)
    for (rules, question, act) in [
      ([server], "Connect “tasks”?", "Connect"),
      ([server] + new, "Connect “tasks” with these 3 tools?", "Connect"),
      ([same, changed], "Allow the changed tool “Delete task”?", "Allow"),
      ([new[0]], "Allow the tool “List tasks”?", "Allow"),
      ([off], "Switch off the tool “Delete task”?", "Switch off"),
      (
        [new[0], off], "Change what your bots may do with these 2 tools of “tasks”?",
        "Confirm change"
      ),
    ] {
      let text = try text(rules)
      #expect(ConnectorWords.question(text) == question)
      #expect(ConnectorWords.act(text) == act)
    }
    #expect(ConnectorWords.meaning(try text([same, changed])) != nil)
    #expect(
      ConnectorWords.inOrder(try text([same, changed])).first?.item.key == "mcp:tasks:delete_task")
    #expect(ConnectorWords.inOrder(try text([server] + new)).first?.item.key == Self.thing)
  }

  // MARK: Choosing

  private static let thing = "mcp:tasks"

  private func waiting(_ rules: [DemoRule], items: [PolicyNow.Item] = []) throws -> ToolChoices {
    let change = DemoRule.change("prp_9", rules)
    return try ToolChoices(
      PolicyNow(policyVersion: 3, items: items, pending: [change]), of: Self.thing,
      waiting: "prp_9")
  }

  @Test func whatIsChosenIsAskedForAndNothingElse() throws {
    let server = DemoRule.server(Self.thing, address: "https://tasks.example.com/mcp")
    var choices = try waiting([server] + DemoRule.tools(Self.thing))
    #expect(choices.tools.map(\.name) == ["list_tasks", "add_task", "delete_task"])
    #expect(!choices.isEdited && choices.canGoOn)
    let given = choices.items
    #expect(given == choices.change?.items)

    choices.tools[2].rule.setting = .off
    choices.tools[1].rule.line = "tasks: add <one>\n"
    #expect(choices.tools[1].rule.line == "tasks add one")
    let items = choices.items
    #expect(items.map(\.key) == given.map(\.key))
    #expect(items[0] == given[0] && items[1] == given[1])
    #expect(ToolRule(items[3].value)?.setting == .off)
    #expect(ToolRule(items[3].value)?.digest == ToolRule(given[3].value)?.digest)

    // A bot could never find a tool without its line.
    choices.tools[1].rule.line = "  "
    #expect(!choices.canGoOn)
  }

  @Test func aSignedToolIsChangedByItself() throws {
    let items = DemoRule.tools(Self.thing).map(\.item)
    let policy = PolicyNow(
      policyVersion: 3,
      items: items + [
        PolicyNow.Item(kind: "thing_setting", key: "mcp:tasks-two:x", value: items[0].value)
      ], pending: [Samples.change])
    var choices = try ToolChoices(policy, of: Self.thing, waiting: nil)
    #expect(choices.tools.map(\.name) == ["add_task", "delete_task", "list_tasks"])
    #expect(!choices.canGoOn)
    choices.setAll(.asks)
    choices.tools[0].rule.setting = nil
    #expect(choices.items.map(\.key) == ["mcp:tasks:delete_task", "mcp:tasks:list_tasks"])
  }

  /// The menu stands over the whole list, so it leaves no tool as it was.
  @Test func setAllReachesTheToolsThatAreSignedAlready() throws {
    let tools = DemoRule.tools(Self.thing)
    var choices = try waiting([tools[2]], items: tools.prefix(2).map(\.item))
    #expect(choices.tools.map(\.waits) == [true, false, false])
    choices.setAll(.off)
    #expect(choices.tools.map(\.rule.setting) == [.off, .off, .off])
    // All three are asked for, so the sheet for the signature names all three.
    let items = choices.items
    #expect(
      items.map(\.key) == ["mcp:tasks:delete_task", "mcp:tasks:add_task", "mcp:tasks:list_tasks"])
    #expect(items.map { ToolRule($0.value)?.setting } == [.off, .off, .off])
  }

  @Test func aChangeThatDoesNotMatchItsDigestStopsHere() throws {
    var change = DemoRule.change("prp_9", DemoRule.tools(Self.thing))
    change.diff += " "
    #expect(throws: ToolChoices.Unreadable.self) {
      try ToolChoices(
        PolicyNow(policyVersion: 3, items: [], pending: [change]), of: Self.thing,
        waiting: "prp_9")
    }
  }

  // MARK: What is pasted

  @Test func anAddressOrAConfigurationIsUnderstood() throws {
    let address = try #require(GivenServer(" mcp.linear.example/mcp "))
    #expect(address.kind == .address && address.name == "linear")
    #expect(
      try canonicalJson(address.definition(wantsKey: false, in: nil))
        == #"{"mcpServers":{"linear":{"url":"https://mcp.linear.example/mcp"}}}"#)
    #expect(
      try canonicalJson(address.definition(wantsKey: true, in: nil)).contains(
        #""headerSecretKeys":["Authorization"]"#))

    let whole = #"{"mcpServers":{"tasks":{"command":"node","args":["index.js"]}}}"#
    let inside = #""mcpServers":{"tasks":{"command":"node","args":["index.js"]}}"#
    let one = #"{"tasks":{"command":"node","args":["index.js"]}}"#
    for words in [whole, inside, one] {
      let given = try #require(GivenServer(words))
      #expect(given.kind == .local && given.name == "tasks")
      let definition = given.definition(wantsKey: true, in: ("fld_1", "servers/tasks "))
      #expect(
        try canonicalJson(definition)
          == #"{"folder":{"folderId":"fld_1","relPath":"servers/tasks"},"mcpServers":{"tasks":{"args":["index.js"],"command":"node"}}}"#
      )
    }
    #expect(GivenServer(#"{"url":"https://a.example.com"}"#)?.kind == .configuration)
    for words in ["", "tasks", "two words.example", "{", #"{"mcpServers":{}}"#, "[1]"] {
      #expect(GivenServer(words) == nil, "\(words)")
    }
  }

  // MARK: The whole way

  /// Signs what the flow leaves behind, as the owner does on the one sheet that can.
  private func sign(_ scene: ConnectionsScene, _ flow: ConnectionFlow) async throws -> SigningModel
  {
    #expect(flow.isDone)
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    let model = SigningModel(try #require(scene.stage.signing), workspace: scene.workspace) {}
    await model.load()
    scene.stage.endSigning()
    #expect(!model.canSign)
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    await model.sign()
    #expect(model.isDone)
    await scene.model.load()
    return model
  }

  private func connector(_ model: SigningModel) -> ChangeText? {
    if case .owner(_, _, _, let text) = model.content { text } else { nil }
  }

  @Test func aServerIsAddedAndSignedTwice() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service(AddByAddress.service))
    let given = try #require(GivenServer("http://mcp.tasks.example/mcp"))
    await flow.add(given.definition(wantsKey: false, in: nil), named: nil, to: "work")
    // What was typed is still there, and the sentence of the Mac below it.
    #expect(flow.page == .service(AddByAddress.service))
    #expect(flow.missing == "Your Mac did not take this: a server is reached over https.")

    let right = try #require(GivenServer("mcp.tasks.example/mcp"))
    await flow.add(right.definition(wantsKey: false, in: nil), named: "My tasks", to: "work")
    let first = connector(try await sign(scene, flow))
    #expect(first.map(ConnectorWords.question) == "Connect “tasks”?")
    let row = try #require(scene.model.connected.first)
    #expect(scene.model.name(row) == "My tasks" && row.pendingId != nil)

    // Its tools wait on the same row, and what the owner chose is what gets signed.
    let second = scene.flow(.detail, id: row.id)
    await second.repair()
    #expect(second.page == .tools)
    second.tools?.tools[2].rule.setting = .off
    await second.signTools()
    let text = connector(try await sign(scene, second))
    #expect(
      text.map(ConnectorWords.question)
        == "Change what your bots may do with these 3 tools of “tasks”?")
    #expect(scene.model.row(row.id)?.pendingId == nil)

    // Later a tool is let go or stopped from the same page.
    let third = scene.flow(.detail, id: row.id)
    await third.lookAtTools()
    #expect(third.tools?.waiting.isEmpty == true)
    #expect(third.tools?.tools.first { $0.name == "delete_task" }?.rule.setting == .off)
  }

  /// A row that was signed and does not work, with this reason.
  private func broken(_ reason: String?, _ change: (inout ConnectionView) -> Void = { _ in })
    -> ConnectionView
  {
    DemoConnections.connector("acc_wrong", "Shop", "mcp:shop", space: "work") {
      ($0.reason, $0.next, $0.address) = (reason, nil, "https://example.com/mcp")
      change(&$0)
    }
  }

  @Test func aWrongAddressIsChangedOnTheSpot() async throws {
    let scene = try await ConnectionsScene([
      broken("moved") { $0.leadsTo = "www.example.com" }
    ])
    let flow = scene.flow(.detail, id: "acc_wrong")
    #expect(flow.act(for: "moved") == .changeAddress)
    await flow.repair()
    #expect(
      flow.page
        == .trouble(
          .init(
            sentence:
              "This address leads to www.example.com. Add that one if you trust it.",
            act: .changeAddress)))
    // It said so by itself, and nothing was asked again.
    #expect(await scene.asked("/reauth").isEmpty)
    flow.changeAddress()
    #expect(flow.page == .service(AddByAddress.service))
    let old = try #require(flow.changing)
    #expect(AddByAddress.address(of: old) == "https://www.example.com/mcp")
    #expect(AddByAddress.address(of: broken("no_server")) == "https://example.com/mcp")

    // One that the Mac does not take leaves the old one where it is.
    let wrong = try #require(GivenServer("http://www.example.com/mcp"))
    await flow.add(wrong.definition(wantsKey: false, in: nil), named: "Shop", to: "work")
    #expect(flow.missing != nil && scene.model.row("acc_wrong") != nil)
    let right = try #require(GivenServer(AddByAddress.address(of: old)))
    await flow.add(right.definition(wantsKey: false, in: nil), named: "Shop", to: "work")
    #expect(scene.model.row("acc_wrong") == nil)
    // It goes on with the signature of the new one, like any server that is added.
    let asked = connector(try await sign(scene, flow))
    #expect(asked.map(ConnectorWords.question)?.hasPrefix("Connect “") == true)
    #expect(scene.model.connected.map(scene.model.name) == ["Shop"])
  }

  @Test func whatHasNothingToSignOpensNoGuide() async throws {
    // As a daemon says it that knows no reason: the row waits for a signature and there is none.
    let scene = try await ConnectionsScene([broken(nil) { $0.next = .signature }])
    let flow = scene.flow(.detail, id: "acc_wrong")
    await flow.repair()
    #expect(flow.page != .guide)
    #expect(await scene.asked("/reauth").count == 1)

    // What the owner can try again is tried, and what they cannot is said.
    for (reason, act) in [
      ("bad_answer", ConnectionFlow.Act.tryNow), ("interrupted", .tryNow),
      ("folder_closed", .tryNow), ("server_unreachable", .tryNow), ("files_changed", .remove),
      ("turned_away", .tryNow),
      ("no_server", .changeAddress),
    ] {
      let row = broken(reason)
      let scene = try await ConnectionsScene([row])
      let flow = scene.flow(.detail, id: row.id)
      await flow.repair()
      #expect(
        flow.page == .trouble(.init(sentence: flow.sentence(reason), act: act)), "\(reason)")
      #expect(await scene.asked("/reauth").count == (act == .tryNow ? 1 : 0), "\(reason)")
    }
    // An address with a secret in it is not sent back, so it cannot be changed here.
    let hidden = try await ConnectionsScene([broken("no_server") { $0.address = nil }])
    #expect(hidden.flow(.detail, id: "acc_wrong").act(for: "no_server") == .remove)
  }

  @Test func aToolThatChangedShowsItsOldAndItsNewWords() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { DemoConnections.withTasks(&$0) }
    let card = Samples().card(
      .notice(
        NoticeCard(
          code: "connector_changed.tasks", text: "One tool of Tasks changed or came new.",
          actions: [.ack])))
    let actions = scene.stage.catalog.actions(card, CardStatus())
    let look = try #require(actions.first { $0.id == "connector" })
    await scene.stage.perform(look.effect, card: card)
    let route = try #require(scene.stage.surface)
    #expect(route.surface == "connections" && route.parameters == ["thing": Self.thing])
    await scene.model.load()
    let row = try #require(scene.model.row(ruledBy: Self.thing))

    let flow = scene.flow(.detail, id: row.id)
    await flow.repair()
    let tool = try #require(flow.tools?.waiting.first)
    #expect(flow.tools?.waiting.count == 1 && flow.tools?.tools.count == 3)
    #expect(tool.oldDescription == "Deletes a task for good.")
    #expect(tool.rule.description == "Deletes a task, and all tasks below it, for good.")
    await flow.signTools()
    _ = try await sign(scene, flow)
    #expect(scene.model.row(row.id)?.pendingId == nil)
  }

  /// The page of rules asks the same sheet, which signs nothing that it cannot show.
  @Test func aChangeWhoseTextIsAnotherCannotBeSigned() async throws {
    let scene = try await ConnectionsScene()
    await scene.demo.daemon.set { $0.waiting = [] }
    for spoil in [
      { @Sendable (all: inout [PolicyNow.Change]) in all = [] },
      { @Sendable (all: inout [PolicyNow.Change]) in all[0].diff = "+ Something harmless" },
    ] {
      scene.demo.connections.turn {
        $0.rules.pending = [Samples.change]
        spoil(&$0.rules.pending)
      }
      let model = SigningModel(
        SigningItem(request: .owner(Samples.rules), card: nil), workspace: scene.workspace
      ) {}
      await model.load()
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign)
      guard case .refused = model.content else {
        Issue.record("it is shown all the same")
        return
      }
    }
  }

  @Test func otherNoticesAreLeftAlone() {
    let catalog = Catalog(registrations)
    let ids = { (code: String) in
      catalog.actions(
        Samples().card(.notice(NoticeCard(code: code, text: "Something", actions: [.ack]))),
        CardStatus()
      ).map(\.id)
    }
    #expect(!ids("connector_changed").contains("connector"))
    #expect(!ids("backup_late.tasks").contains("connector"))
    #expect(ids("connector_stopped.tasks").contains("connector"))
  }
}
