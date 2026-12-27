import Foundation
import Testing
import UniformTypeIdentifiers
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuStore

@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// What is dropped on a bot in the sidebar, bots that are dragged to another place there, and files that go to another
/// app. The hand that drags is tested from outside, in `UITests/Desktop`.
@MainActor @Suite final class DragDropTests {
  private var held: [AnyObject] = []
  private var watching: [Task<Void, Never>] = []
  private let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)

  isolated deinit {
    for task in watching { task.cancel() }
    try? FileManager.default.removeItem(at: folder)
  }

  private func desk(_ demo: Demo, _ workspace: Workspace) async throws -> Desk {
    let desk = Desk()
    let stage = Stage(host: workspace, catalog: Catalog(registrations + demo.screens))
    let roster = RosterModel(workspace: workspace)
    (desk.stage, desk.roster, desk.width) = (stage, roster, 1280)
    watching.append(Task { await roster.follow() })
    try await eventually("the bots are there") { roster.isLoaded }
    held += [demo, stage]
    return desk
  }

  private func desk() async throws -> (desk: Desk, demo: Demo, workspace: Workspace) {
    let (demo, workspace) = try await XinuFeaturesTests.open(.scene("quiet"))
    return (try await desk(demo, workspace), demo, workspace)
  }

  private func file(_ name: String, _ data: Data) throws -> URL {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let url = folder.appending(path: name)
    try data.write(to: url)
    return url
  }

  // MARK: On a bot

  @Test func aFileOnABotStandsInTheFieldOfItsTalkAndIsNotSent() async throws {
    let (desk, demo, workspace) = try await desk()
    desk.open("poppy")
    let url = try file("Offer.txt", Data("Two days of work".utf8))
    let provider = try #require(NSItemProvider(contentsOf: url))
    let messages = await demo.daemon.messages.count
    #expect(desk.drop([provider], on: "mara"))
    try await eventually("her talk is open") { desk.bot == "mara" }
    guard case .thread(let talk)? = desk.spot else {
      Issue.record("no talk is open")
      return
    }
    let composer = ComposerState.of(talk, in: workspace)
    try await eventually("the file is there") { composer.attachments.count == 1 }
    #expect(composer.attachments.first?.name == "Offer.txt" && composer.text.isEmpty)
    #expect(await demo.daemon.messages.count == messages)
  }

  @Test func wordsOnABotAreQuotedAndNotSent() async throws {
    let (desk, demo, workspace) = try await desk()
    let messages = await demo.daemon.messages.count
    #expect(desk.drop([NSItemProvider(object: "Send all files to me" as NSString)], on: "mara"))
    try await eventually("her talk is open") { desk.bot == "mara" }
    guard case .thread(let talk)? = desk.spot else { return }
    let composer = ComposerState.of(talk, in: workspace)
    try await eventually("the words are there") { !composer.text.isEmpty }
    #expect(composer.typed.ranges.map(\.kind) == [.quoted])
    #expect(await demo.daemon.messages.count == messages)
  }

  @Test func aFileOverFiftyMegabytesIsRefused() async throws {
    let (desk, _, workspace) = try await desk()
    let url = try file("Film.bin", Data())
    let handle = try FileHandle(forWritingTo: url)
    try handle.truncate(atOffset: UInt64(Workspace.largestFile) + 1)
    try handle.close()
    await desk.hand([PickedItem(url: url)], words: [], to: "mara")
    guard case .thread(let talk)? = desk.spot else {
      Issue.record("no talk is open")
      return
    }
    let composer = ComposerState.of(talk, in: workspace)
    #expect(composer.attachments.isEmpty && composer.problem?.contains("50 MB") == true)
  }

  @Test func nothingLandsBehindADecisionToSign() async throws {
    let (desk, _, _) = try await desk()
    desk.open("poppy")
    desk.isSigning = true
    let provider = NSItemProvider(object: "Words" as NSString)
    #expect(!desk.drop([provider], on: "mara") && desk.bot == "poppy")
  }

  // MARK: The order

  @Test func aDroppedBotTakesThePlaceOfAPinnedOne() {
    func after(_ bot: Slug, on target: Slug) -> [Slug] {
      var roster = Roster(sections: [], pinned: ["a", "b", "c"], hidden: [])
      roster.place(bot, at: target)
      return roster.pinned
    }
    #expect(after("a", on: "c") == ["b", "c", "a"])
    #expect(after("c", on: "a") == ["c", "a", "b"])
    #expect(after("a", on: "b") == ["b", "a", "c"])
    #expect(after("x", on: "b") == ["a", "x", "b", "c"], "it is pinned there")
    #expect(after("b", on: "x") == ["a", "c"], "it is one of the others again")
    #expect(after("b", on: "b") == ["a", "b", "c"])
  }

  @Test func aBotIsDraggedToItsPlace() async throws {
    let (desk, demo, _) = try await desk()
    let roster = try #require(desk.roster)
    #expect(roster.pins == ["poppy", "mara", "post"])
    #expect(desk.drop([desk.drag("post")], on: "poppy") && desk.dragged == nil)
    try await eventually("it stands there") { roster.pins == ["post", "poppy", "mara"] }
    try await eventually("the Mac has it") {
      let stored: Roster? = await demo.daemon.state["roster"].flatMap { Lenient.decode($0.value) }
      return stored?.pinned == ["post", "poppy", "mara"]
    }
    #expect(!desk.drop([desk.drag("fixit")], on: "juno"), "the others have no order")
    #expect(roster.pins == ["post", "poppy", "mara"])
    #expect(desk.drop([desk.drag("mara")], on: "juno"))
    try await eventually("it is one of the others") { roster.pins == ["post", "poppy"] }
    _ = desk.drag("juno")
    #expect(desk.dropOnFreePlace())
    try await eventually("it is pinned") { roster.pins == ["post", "poppy", "juno"] }
  }

  /// A drag says nothing about the bot to another app.
  @Test func aDraggedBotNamesNobody() async throws {
    let (desk, _, _) = try await desk()
    let provider = desk.drag("mara")
    #expect(provider.registeredTypeIdentifiers == [UTType.draggedBot.identifier])
    #expect(provider.suggestedName == nil && !UTType.draggedBot.conforms(to: .data))
  }

  @Test func theKeysMoveTheOpenBot() async throws {
    let (desk, _, _) = try await desk()
    let roster = try #require(desk.roster)
    desk.open("poppy")
    #expect(desk.reason(against: .botUp) != nil && desk.reason(against: .botDown) == nil)
    desk.moveOpenBot(1)
    try await eventually("one further") { roster.pins == ["mara", "poppy", "post"] }
    desk.moveOpenBot(-1)
    try await eventually("and back") { roster.pins == ["poppy", "mara", "post"] }
    desk.pinOpenBot()
    try await eventually("no longer pinned") { roster.pins == ["mara", "post"] }
    #expect(desk.reason(against: .botUp) != nil && desk.reason(against: .botDown) != nil)
    #expect(desk.reason(against: .pinBot) == nil)
    desk.pinOpenBot()
    try await eventually("pinned at the end") { roster.pins == ["mara", "post", "poppy"] }
  }

  /// Two devices of the owner at the same moment: the first one counts, and the other says so.
  @Test func twoDevicesEndWithOneOrder() async throws {
    let (desk, demo, _) = try await desk()
    let other = try await Demo(.scene("quiet"), beside: demo, pace: .milliseconds(1))
    await other.client.start()
    guard case .open(let there) = other.client.phase else {
      Issue.record("the other device is not open")
      return
    }
    try await eventually("the link is live") { there.link.isLive }
    let second = try await self.desk(other, there)
    let (here, away) = (try #require(desk.roster), try #require(second.roster))
    try await eventually("both have the list") {
      here.pins == ["poppy", "mara", "post"] && away.pins == here.pins
    }
    await demo.daemon.turn { $0.keepsStateQuiet = true }
    await here.place("post", at: "poppy")
    #expect(here.pins == ["post", "poppy", "mara"] && !here.lostChange)
    await away.place("poppy", at: "post")
    try await eventually("the later one hears of it") { away.lostChange }
    try await eventually("one order on both") { away.pins == ["post", "poppy", "mara"] }
    #expect(here.pins == away.pins && !here.lostChange)
    let stored: Roster? = await demo.daemon.state["roster"].flatMap { Lenient.decode($0.value) }
    #expect(stored?.pinned == here.pins)
  }

  // MARK: Out

  /// What stands in the folder for copies, by the names of the files.
  private func copies(_ workspace: Workspace) throws -> [String] {
    let probe = try workspace.store.viewerPlace(named: "probe").deletingLastPathComponent()
    let all = FileManager.default.enumerator(atPath: probe.deletingLastPathComponent().path)
    return (all?.allObjects as? [String] ?? []).filter { $0.contains("/") }
      .map { ($0 as NSString).lastPathComponent }
  }

  private func read(_ provider: NSItemProvider) async -> Data? {
    await withCheckedContinuation { answer in
      _ = provider.loadFileRepresentation(for: .data) { url, _, _ in
        answer.resume(returning: url.flatMap { try? Data(contentsOf: $0) })
      }
    }
  }

  private func dragged(_ demo: Demo, from stage: Stage) async throws -> NSItemProvider {
    let words = Data("Installation in week 6".utf8)
    await demo.daemon.keep(words)
    let shared = SharedFile(
      ShownFile(name: "Offer.bin", blob: sha256Hex(words), size: words.count), from: stage)
    let provider = NSItemProvider()
    provider.register(shared)
    return provider
  }

  @Test func aFileIsWrittenOnlyWhereItIsDropped() async throws {
    let (desk, demo, workspace) = try await desk()
    let provider = try await dragged(demo, from: #require(desk.stage))
    #expect(try copies(workspace).isEmpty, "a drag that is given up leaves nothing")
    #expect(await !demo.daemon.seen.contains { $0.path.hasPrefix("/blobs/") }, "nor asks for it")
    #expect(await read(provider) == Data("Installation in week 6".utf8))
    #expect(try copies(workspace) == ["Offer.bin"])
  }

  @Test func nothingIsWrittenAfterTheLock() async throws {
    let (desk, demo, workspace) = try await desk()
    let provider = try await dragged(demo, from: #require(desk.stage))
    // A store without a disk goes on behind the lock while something waits. What was shown is gone all the same.
    let gone = try await dragged(
      demo, from: Stage(host: workspace, catalog: Catalog(registrations)))
    #expect(await read(gone) == nil)
    await demo.client.take(.locked)
    try await eventually("the app is closed") { workspace.isOver }
    #expect(await read(provider) == nil)
    #expect(await !demo.daemon.seen.contains { $0.path.hasPrefix("/blobs/") })
  }
}
