import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What others wrote: from a link or a file to what the bots can do with it (L28b, rule 36).
@MainActor @Suite struct PlugInTests {
  private struct Scene {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage
    let model: PlugInsModel

    @MainActor func adding(patience: Duration = PlugInImport.patience) -> AddPlugInModel {
      AddPlugInModel(workspace, pause: .milliseconds(1), patience: patience)
    }
    var fake: FakePlugIns { get async { await demo.daemon.plugIns } }
    /// What the owner does on the sheet that the page opens.
    @MainActor func signs() async throws -> OwnerBody {
      let asked = try #require(stage.signing)
      guard case .owner(let body) = asked.request else { throw CancellationError() }
      let sheet = SigningModel(asked, workspace: workspace, close: stage.endSigning)
      await sheet.load()
      sheet.end(of: sheet.reading, isVisible: true)
      await sheet.sign()
      #expect(sheet.problem == nil && stage.signing == nil)
      await model.read()
      return body
    }
  }

  private func opened(_ all: [ExtensionShown] = []) async throws -> Scene {
    let demo = try await Demo(.talks, pace: .milliseconds(1))
    await demo.client.start()
    guard case .open(let workspace) = demo.client.phase else { throw CancellationError() }
    try await eventually("the link is live") { workspace.link.isLive }
    await demo.daemon.turn { $0.plugIns.all = all }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = PlugInsModel(workspace, stage, pause: .milliseconds(1))
    await model.read()
    return Scene(demo: demo, workspace: workspace, stage: stage, model: model)
  }

  private func skill(_ name: String, _ scene: Scene) throws -> ExtensionSkill {
    let one = try #require(scene.model.plugIn("garden-helper"))
    return try #require(PlugInWords.skills(one.items).first { $0.name == name })
  }

  // MARK: The way in

  @Test func aLinkIsToldFromOtherWords() {
    for words in [
      "github.com/example/garden", " https://github.com/example/garden.git ",
      "https://github.com/example/garden/tree/feature/beans/plug/in",
      "https://gitlab.com/example/garden/-/tree/main/in",
    ] {
      #expect(PlugInLink.isOne(words), "\(words)")
    }
    for words in ["", "a garden", "http://github.com/a/b", "file:///etc", "github.com/a", "garden"]
    {
      #expect(!PlugInLink.isOne(words), "\(words)")
    }
  }

  /// The Mac reads the link and takes the newest version. Only who wants another one names it.
  @Test func aLinkGoesAsItWasPasted() async throws {
    let scene = try await opened()
    let model = scene.adding()
    model.link = " github.com/example/garden\n"
    await model.fetch()
    #expect(model.step == .done("garden-helper"))
    let link: JSONObject = [
      "kind": .string("link"), "link": .string("github.com/example/garden"),
    ]
    #expect(await scene.fake.asked == [.object(link)])
    await scene.model.read()
    #expect(scene.model.waiting.map(\.id) == ["garden-helper"])
    #expect(scene.stage.signing == nil, "nothing is signed before the owner has looked at it")

    model.version = " v1.0.0 "
    #expect(model.wish == .object(link.merging(["version": .string("v1.0.0")]) { $1 }))
  }

  @Test func aLinkThatFitsTwoVersionsIsAskedAbout() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn {
      $0.plugIns.meanings = [("feature/beans", nil), ("feature", "beans")]
    }
    let model = scene.adding()
    model.link = "https://github.com/example/garden/tree/feature/beans"
    await model.fetch()
    guard case .which(let meanings) = model.step else {
      Issue.record("\(model.step)")
      return
    }
    #expect(meanings.map(\.version) == ["feature/beans", "feature"])
    await model.take(meanings[1])
    #expect(model.step == .done("garden-helper"))
    #expect(
      await scene.fake.asked.last
        == .object([
          "kind": .string("git"), "url": .string("https://github.com/example/garden"),
          "version": .string("feature"), "subdir": .string("beans"),
        ]))
  }

  @Test func aListOnTheWebSaysWhereEachOfItIs() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.plugIns.isList = true }
    let model = scene.adding()
    model.link = "github.com/example/garden"
    await model.fetch()
    guard case .list(let list) = model.step, let entry = list.entries.first else {
      Issue.record("\(model.step)")
      return
    }
    await model.take(entry: entry)
    #expect(model.step == .done("garden-helper"))
    #expect(await scene.fake.asked.last == entry.source && entry.source != nil)
  }

  /// The words that the owner reads name no part of a repository that they have not typed.
  @Test func aLinkToNothingSaysWhatToCheck() async throws {
    let scene = try await opened()
    let model = scene.adding()
    model.link = "github.com/example/garden"
    for (code, field, reason, words) in [
      ("invalid_argument", nil, "no_plug_in", "There is nothing at this link that a bot can use."),
      (
        "not_found", "version", nil, "It has no such version. Check the link, or take the newest."
      ),
      ("not_found", "subdir", nil, "It has no such folder. Check the link."),
      (
        "not_found", "url", nil,
        "Nothing at this link is open to everybody. Check that it is written right."
      ),
    ] as [(String, String?, String?, String)] {
      await scene.demo.daemon.turn {
        $0.plugIns.fails = "the repository has said no"
        $0.plugIns.fault = (code, field, reason)
      }
      await model.fetch()
      #expect(model.step == .failed(words))
      model.back()
    }
  }

  @Test func aBotIsAskedInANewChatAndOnlyTheOwnerSends() async throws {
    let scene = try await opened()
    let model = scene.adding()
    let first = try #require(await model.ask())
    #expect(first.words == "Find me a plug-in that can " && first.thread != nil)
    model.link = " github.com/example/garden "
    let second = try #require(await model.ask())
    #expect(second.words == "Add this plug-in for me: github.com/example/garden")
    #expect(second.thread != first.thread && model.problem == nil)
    #expect(await scene.fake.asked.isEmpty)
  }

  @Test func aFolderGoesAsAnArchiveAndCanBeAList() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.plugIns.isList = true }
    let folder = FileManager.default.temporaryDirectory
      .appending(path: UUID().uuidString, directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    try Data("{}".utf8).write(to: folder.appending(path: "marketplace.json"))
    let model = scene.adding()
    await model.take(folder)
    guard case .list(let list) = model.step else {
      Issue.record("\(model.step)")
      return
    }
    #expect(list.entries.map(\.isImportable) == [true, false])
    await model.take(entry: list.entries[0])
    #expect(model.step == .done("garden-helper"))
    let asked = await scene.fake.asked
    guard case .object(let first)? = asked.first, case .object(let last)? = asked.last,
      case .string(let sha)? = first["blob"]
    else {
      Issue.record("\(asked)")
      return
    }
    #expect(await scene.demo.daemon.blob(sha)?.starts(with: Data("PK".utf8)) == true)
    #expect(last["entry"] == .string("Garden Helper") && last["in"] == .object(first))
  }

  @Test func whatIsNoPlugInSaysSoInTheWordsOfTheMac() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn {
      $0.plugIns.fails = "this repository is not one that everybody can read"
    }
    let model = scene.adding()
    model.link = "https://github.com/example/garden/tree/v1"
    await model.fetch()
    #expect(model.step == .failed("This repository is not one that everybody can read."))
    model.back()
    #expect(model.step == .choosing && model.link.hasSuffix("/v1"), "the link is still there")
  }

  @Test func anImportCanBeStopped() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.plugIns.isSlow = true }
    let model = scene.adding()
    model.link = "https://github.com/example/garden/tree/v1"
    let work = Task { await model.fetch() }
    try await eventually("it reads") { await !scene.fake.asked.isEmpty && model.step == .reading }
    model.stop()
    #expect(model.step == .failed(PlugInWords.stopped))
    try await eventually("it has ended on the Mac") { await scene.fake.stopped }
    await work.value
    #expect(model.step == .failed(PlugInWords.stopped))
    #expect(await scene.fake.all.isEmpty)
  }

  /// The Mac was done in the moment in which the owner stopped it. What they were told stays.
  @Test func aLateEndChangesNothingAfterAStop() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.holdsAnswer = "/imports/imp_plug_1" }
    let model = scene.adding()
    model.link = "github.com/example/garden"
    let first = Task { await model.fetch() }
    try await eventually("the Mac has its answer") { await scene.demo.daemon.waiting == 1 }
    model.stop()
    await scene.demo.daemon.letGo()
    await first.value
    #expect(model.step == .failed(PlugInWords.stopped))

    // Nor does it end the one that has begun since.
    model.back()
    await scene.demo.daemon.turn {
      $0.plugIns.isSlow = true
      $0.holdsAnswer = "/imports/imp_plug_2"
    }
    let second = Task { await model.fetch() }
    try await eventually("the Mac answers again") { await scene.demo.daemon.waiting == 1 }
    model.stop()
    model.back()
    let third = Task { await model.fetch() }
    try await eventually("the third is read") { await scene.fake.asked.count == 3 }
    await scene.demo.daemon.letGo()
    await second.value
    #expect(model.step == .reading)
    model.stop()
    await third.value
  }

  @Test func whoLeavesThePageEndsTheImport() async throws {
    let scene = try await opened([FakePlugIns.off("same_files")])
    await scene.demo.daemon.turn { $0.plugIns.isSlow = true }
    let model = scene.adding()
    model.link = "github.com/example/garden"
    let adding = Task { await model.fetch() }
    try await eventually("it reads") { await scene.fake.asked.count == 1 }
    model.leave()
    #expect(model.step == .choosing && !model.link.isEmpty)
    try await eventually("it has ended on the Mac") { await scene.fake.stopped }
    await adding.value

    // The page of one that is fetched again: no sheet comes up for whoever is gone.
    let source = try #require(try scene.model.plugIn("garden-helper")?.source?.json())
    let bringing = Task { await scene.model.bring(source) }
    try await eventually("it is fetched") { await scene.fake.asked.count == 2 }
    #expect(await !scene.fake.stopped)
    scene.model.leave()
    try await eventually("this one has ended too") { await scene.fake.stopped }
    await bringing.value
    #expect(scene.stage.signing == nil && scene.model.problem == nil && !scene.model.isBusy)
  }

  @Test func anImportWithoutAnEndIsGivenUp() async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn { $0.plugIns.isSlow = true }
    let model = scene.adding(patience: .milliseconds(50))
    model.link = "github.com/example/garden"
    await model.fetch()
    #expect(model.step == .failed(PlugInWords.problem(PlugInTooSlow())))
    try await eventually("it has ended on the Mac") { await scene.fake.stopped }
  }

  // MARK: Two signatures

  @Test func installingTurnsNothingOnAndEachSkillIsSignedByItself() async throws {
    let scene = try await opened([FakePlugIns.garden])
    let new = try #require(scene.model.plugIn("garden-helper"))
    #expect(PlugInWords.state(new) == "Waits for your yes" && PlugInWords.short(new) == "New")
    await scene.model.sign(FakePlugIns.question)
    guard case .proposal(let signed) = try await scene.signs() else {
      Issue.record("not the question of the plug-in")
      return
    }
    #expect(signed.proposalId == FakePlugIns.question)
    let one = try #require(scene.model.plugIn("garden-helper"))
    #expect(one.state == .installed && one.proposalId == nil)
    #expect(PlugInWords.state(one) == "Off")

    await scene.model.turn([try skill("sowing", scene)], on: true)
    #expect(try !skill("sowing", scene).enabled, "it is on once it is signed")
    guard case .policy = try await scene.signs() else {
      Issue.record("not a change of the rules")
      return
    }
    #expect(try skill("sowing", scene).enabled && !skill("watering", scene).enabled)
    #expect(
      PlugInWords.state(try #require(scene.model.plugIn("garden-helper"))) == "1 of 3 on")
  }

  @Test func aNoTakesTheNewOneAwayAndNeedsNoFace() async throws {
    let scene = try await opened([FakePlugIns.garden])
    await scene.model.decline(FakePlugIns.question)
    #expect(scene.model.all?.isEmpty == true && scene.stage.signing == nil)
    #expect(await scene.fake.ended == ["reject garden-helper"])
    await scene.model.sign(FakePlugIns.question)
    #expect(scene.model.problem == PlugInWords.answered && scene.stage.signing == nil)
  }

  @Test func removingNeedsNoSignature() async throws {
    let scene = try await opened([FakePlugIns.withUpdate])
    await scene.model.remove("garden-helper")
    #expect(scene.model.all?.isEmpty == true && scene.model.problem == nil)
    #expect(scene.stage.signing == nil)
  }

  @Test func whoRemovesOneHearsWhatReliedOnItAndWhatStays() {
    var one = FakePlugIns.leanedOn
    #expect(
      PlugInWords.removal(one).components(separatedBy: "\n\n").dropFirst() == [
        "Your routine \"Water the beds\" has used it and goes on without it.",
        "Seeds stays in Connections with its sign-in, unless you disconnect it too.",
      ])
    #expect(PlugInWords.removalToo(one.connections ?? []) == "Remove it and disconnect Seeds")
    one.routines = (1...6).map { "R\($0)" }
    #expect(PlugInWords.removal(one).contains("and 2 more have used it"))
    (one.routines, one.connections) = ([], nil)
    #expect(!PlugInWords.removal(one).contains("\n"))
  }

  @Test func aConnectionGoesWithItOnlyWhereTheOwnerSaysSo() async throws {
    func ended(_ scene: Scene) async -> [String] {
      await scene.demo.daemon.seen.filter { $0.method == "DELETE" }.map(\.path)
    }
    let staying = try await opened([FakePlugIns.leanedOn])
    await staying.model.remove("garden-helper")
    #expect(await ended(staying) == ["/extensions/garden-helper"])

    let going = try await opened([FakePlugIns.leanedOn])
    let account = "/accounts/acc_seeds"
    await going.demo.daemon.turn {
      $0.refusals[account] = ErrorBody(code: .providerError, message: "", retryable: false)
    }
    let connections = try #require(going.model.plugIn("garden-helper")?.connections)
    await going.model.remove("garden-helper", disconnecting: connections)
    #expect(going.model.problem != nil && going.model.plugIn("garden-helper") != nil)
    #expect(await ended(going) == [account], "the plug-in stays while its connection does")
    await going.demo.daemon.turn { $0.refusals[account] = nil }
    await going.model.remove("garden-helper", disconnecting: connections)
    #expect(await ended(going) == [account, account, "/extensions/garden-helper"])
    #expect(going.model.problem == nil && going.model.all?.isEmpty == true)
  }

  // MARK: What the owner reads

  @Test func anUpdateNamesWhatItBringsAndTakes() async throws {
    let scene = try await opened([FakePlugIns.withUpdate])
    let one = try #require(scene.model.plugIn("garden-helper"))
    let update = try #require(one.update)
    #expect(PlugInWords.state(one) == "A new version waits" && PlugInWords.short(one) == "Update")
    #expect(PlugInWords.way(update) == "New version 2.0.0")
    #expect(
      PlugInWords.changes(update, of: one) == [
        "New, and off: Weeding", "Changed, and off: Sowing", "No longer in it: Slugs, seeds",
      ])
    #expect(PlugInWords.files(update) == "4 files different")
    await scene.model.sign(FakePlugIns.question)
    _ = try await scene.signs()
    let now = try #require(scene.model.plugIn("garden-helper"))
    #expect(now.version == "2.0.0" && now.update == nil && now.previousDigest == one.digest)
  }

  @Test func whatIsOffSaysWhyAndWhatHelps() async throws {
    let archive = #"{"kind":"archive","blob":"\#(String(repeating: "e", count: 64))"}"#
    func words(_ found: String, _ source: String? = nil) throws -> String {
      let one = FakePlugIns.off(found, source: source)
      return PlugInWords.off(try #require(one.off), one.source)
    }
    #expect(try words("offered").contains("Sign once more"))
    #expect(try words("looking").contains("fetching it again"))
    #expect(try words("other_files").contains("something else now"))
    #expect(try words("unreachable").contains("tries again by itself"))
    #expect(try words("unreachable", archive).contains("Choose its file again"))
    let stopped = try words("import_again")
    #expect(stopped.contains("Import it again"))
    #expect(!stopped.contains("tries again by itself"))
    #expect(try words("a_new_word").contains("Add it once more"))

    // Asking for the same once more goes with the words that it came with, and ends at the signature.
    for found in ["same_files", "import_again"] {
      try await importAgain(found)
    }
  }

  private func importAgain(_ found: String) async throws {
    let scene = try await opened([FakePlugIns.off(found)])
    let source = try #require(try scene.model.plugIn("garden-helper")?.source?.json())
    await scene.model.bring(source)
    #expect(await scene.fake.asked == [source])
    #expect(scene.stage.signing != nil && scene.model.problem == nil)
    _ = try await scene.signs()
    let back = try #require(scene.model.plugIn("garden-helper"))
    #expect(back.state == .installed && back.off == nil)
  }

  /// The words on a skill that only show when somebody looks into its file.
  @Test func whatNobodySeesIsSaid() async throws {
    let scene = try await opened([FakePlugIns.garden])
    #expect(
      PlugInWords.notes(try skill("slugs", scene)) == ["Holds 12 characters that nobody sees"])
    #expect(PlugInWords.notes(try skill("sowing", scene)).isEmpty)
    #expect(PlugInWords.notes(try skill("watering", scene)).isEmpty)
  }

  // MARK: Its programs

  private func beds(_ scene: Scene) throws -> ExtensionLocalServer {
    let one = try #require(scene.model.plugIn("garden-helper"))
    return try #require(
      one.items.compactMap { if case .localServer(let server) = $0 { server } else { nil } }.first)
  }

  /// The app says which server is meant and never what it starts, and the key is asked for on the page of the connection.
  @Test func aServerOfItIsAddedAsAConnection() async throws {
    let scene = try await opened([FakePlugIns.withPrograms])
    let server = try beds(scene)
    let touches = PlugInWords.touches(FakePlugIns.withPrograms)
    #expect(touches.contains { $0.contains("bot’s own Mac") })
    #expect(!touches.contains { $0.contains("They stay off") })
    #expect(PlugInWords.runs(.localServer(server)) && server.added == nil)
    let words = PlugInWords.there(server)
    #expect(
      words.contains("May reach: weather.example") && words.contains("Asks you for: BEDS_KEY"))
    #expect(!words.contains { $0.contains("~/Garden") }, "it gets no folder of the owner")

    await scene.model.add(server, of: "garden-helper", to: "work")
    #expect(scene.model.problem == nil)
    let asked = try #require(
      await scene.demo.daemon.seen.last { $0.method == "POST" && $0.path == "/accounts" })
    let body = try JSONDecoder().decode(JSONObject.self, from: asked.body)
    #expect(body["service"] == .string("mcp.address") && body["space"] == .string("work"))
    #expect(
      body["definition"]
        == .object([
          "plugIn": .object(["id": .string("garden-helper"), "server": .string("beds")]),
          "hosts": .array([]),
        ]))
    let added = try #require(try beds(scene).added)
    #expect(added.space == "work" && added.hosts == ["weather.example"])

    // Another place is one more question, in the space where it is.
    await scene.model.add(
      try beds(scene), of: "garden-helper", to: added.space,
      reaching: added.hosts + ["tiles.example"])
    #expect(try beds(scene).added?.hosts == ["tiles.example", "weather.example"])
  }

  @Test func whatTheMacDoesNotTakeIsSaidOnThePage() async throws {
    let scene = try await opened([FakePlugIns.withPrograms])
    let server = try beds(scene)
    await scene.demo.daemon.turn { $0.plugIns.refuses = "this plug-in is not installed now" }
    await scene.model.add(server, of: "garden-helper", to: "personal")
    #expect(
      scene.model.problem == "Your Mac did not take this: this plug-in is not installed now.")
    #expect(try beds(scene).added == nil)
  }

  @Test func aServerSaysWhereItWasKeptFromAndWhyItCannotRun() async throws {
    let scene = try await opened([FakePlugIns.withPrograms])
    var server = try beds(scene)
    server.added = ExtensionServerAdded(
      accountId: "acc_1", space: "work", older: true, hosts: ["weather.example"],
      refused: ["other.example"])
    let words = PlugInWords.there(server)
    #expect(words.contains("Its tools are added for Work."))
    #expect(words.contains("They are still those of the version before."))
    #expect(words.contains("It also wanted to reach: other.example"))
    server.cannot = "it wants a container"
    #expect(!PlugInWords.runs(.localServer(server)))
    #expect(PlugInWords.off(server) == "It wants a container.")

    // A daemon without that Mac says that nothing is built, and nothing can be added.
    let before = try await opened([FakePlugIns.garden])
    let old = try beds(before)
    #expect(!PlugInWords.runs(.localServer(old)) && PlugInWords.off(old) == PlugInWords.notYet)
  }

  /// One that brings no skill is no empty one.
  @Test func aPlugInOfProgramsAloneSaysWhatCanBeAdded() throws {
    var one = FakePlugIns.withPrograms
    let sowing = try #require(PlugInWords.skills(one.items).first { $0.name == "sowing" })
    #expect(
      PlugInWords.notes(sowing, runsScripts: true) == ["1 program in it runs in the bot’s own Mac"])
    one.items.removeAll { if case .skill = $0 { true } else { false } }
    #expect(PlugInWords.state(one) == "Its tools can be added")
    one.items.removeAll { if case .localServer = $0 { true } else { false } }
    #expect(PlugInWords.state(one) == "Nothing in it can be turned on yet")
  }

  @Test func eachSaysInOneSentenceWhatTheBotsCanDo() {
    var one = FakePlugIns.garden
    let theirs = "Its maker says: "
    #expect(
      PlugInWords.sentence(one)
        == theirs + "What to sow, when to water, and what to do about slugs.")
    one.description = "Plans the beds. Written over ten years."
    #expect(PlugInWords.sentence(one) == theirs + "Plans the beds.")
    one.description = nil
    #expect(PlugInWords.sentence(one).hasPrefix("For sowing, watering"))
    one.items = Array(one.items.prefix(1))
    #expect(PlugInWords.sentence(one) == theirs + "When each seed goes into the ground")
    one.items = []
    #expect(PlugInWords.sentence(one) == "It says nothing about itself.")
  }

  @Test func whereItCameFromStandsOnThePageItself() {
    let one = FakePlugIns.garden
    #expect(
      PlugInWords.cameFrom(one.source, one.git) == "Came from github.com/example/garden",
      "its version stands in the technical details")
    #expect(PlugInWords.from(one.source, one.git) == "github.com/example/garden, v1.0.0")
    #expect(PlugInWords.cameFrom(nil, nil) == "Nobody knows any more where it came from")
  }

  @Test func whatItMayTouchIsSaidInPlainWords() {
    var one = FakePlugIns.garden
    #expect(PlugInWords.touches(one).count == 2)
    #expect(PlugInWords.touches(one).last == "It also holds programs. They stay off.")
    #expect(
      PlugInWords.servers(one.items).map(PlugInWords.reaches)
        == ["It wants to reach seeds.example. It cannot until you connect it."])
    one.items = Array(one.items.prefix(1))
    one.unsupported = []
    #expect(PlugInWords.touches(one).count == 1)
  }

  /// Words of somebody who writes programs stand only under the technical details.
  @Test func theFirstPageNeedsNoKnowledgeOfPrograms() {
    for one in [FakePlugIns.garden, FakePlugIns.withUpdate, FakePlugIns.off("same_files")] {
      var words = [
        PlugInWords.card, PlugInWords.promise, PlugInWords.state(one), PlugInWords.short(one),
        PlugInWords.removal(FakePlugIns.leanedOn), PlugInWords.cameFrom(one.source, one.git),
      ]
      words += PlugInWords.touches(one)
      words += PlugInWords.servers(one.items).map(PlugInWords.reaches)
      if let update = one.update { words += PlugInWords.changes(update, of: one) }
      if let off = one.off { words.append(PlugInWords.off(off, one.source)) }
      for word in ["skill", "repository", "commit", "digest", "hook", "script"] {
        #expect(!words.contains { $0.lowercased().contains(word) }, "\(word): \(words)")
      }
    }
  }

  // MARK: The sheet

  @Test func theSheetAsksWhatTheTextSays() throws {
    let digest = String(repeating: "a", count: 64)
    func text(_ first: String, _ second: String = "Its name here: garden") -> String {
      "\(first)\n\(second)\nIts digest: \(digest)\nFrom a folder of yours.\n"
    }
    let body = OwnerBody.proposal(
      OwnerProposal(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", proposalId: "prp_1", diffDigest: digest,
        confirmReplace: false))
    for (first, act) in [
      ("Install the plug-in \"Garden\"", "Install"), ("Update the plug-in \"Garden\"", "Update"),
      ("Go back to the version before of the plug-in \"Garden\"", "Go back"),
    ] {
      #expect(OwnerWords.title(body, text(first)) == first)
      #expect(OwnerWords.act(body, text(first)) == act)
    }
    // A sentence of a bot that only begins like one is what it was before.
    for other in [
      "Install the plug-in \"Garden\"",
      text("Install the plug-in \"Garden\"", "Its name is garden"),
      text("Remember the plug-in \"Garden\""),
    ] {
      #expect(OwnerWords.title(body, other) == "Keep this suggestion")
    }
  }
}
