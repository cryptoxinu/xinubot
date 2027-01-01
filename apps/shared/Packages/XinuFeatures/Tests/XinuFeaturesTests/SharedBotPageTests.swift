import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A bot for somebody else, and one that came from them: seen whole, signed, and only then there.
@MainActor @Suite struct SharedBotPageTests {
  private func sign(_ body: OwnerBody, _ workspace: Workspace) async {
    let sheet = SigningModel(SigningItem(request: .owner(body), card: nil), workspace: workspace) {}
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    #expect(sheet.canSign)
    await sheet.sign()
  }

  private func source() throws -> SharedBotSource {
    guard let url = URL(string: FakeBots.link), case .sharedBot(let source)? = AppLink(url) else {
      throw CancellationError()
    }
    return source
  }

  // MARK: Out

  @Test func theOwnerSeesWhatGoesAndWhatStays() async throws {
    let (demo, workspace) = try await open()
    let bot = try #require(await demo.daemon.bots.first)
    let model = ShareBotModel(bot.slug, workspace)
    await model.read()
    let answer = try #require(model.answer)
    #expect(answer.link == FakeBots.link && answer.bot.name == bot.name)
    #expect(answer.fileName == "\(bot.name).xinubot" && !answer.leftOut.isEmpty)
    let message = SharedBotWords.message(name: answer.bot.name, link: FakeBots.link)
    #expect(message.components(separatedBy: "\n").last == FakeBots.link)
  }

  @Test func whatCannotBeSharedLeavesNothingToSend() async throws {
    let (_, workspace) = try await open()
    let model = ShareBotModel("nobody", workspace)
    await model.read()
    #expect(model.answer == nil && model.problem != nil)
  }

  // MARK: In

  @Test func aLinkIsSeenThenSignedAndThenTheBotIsThere() async throws {
    let (demo, workspace) = try await open()
    let model = SharedBotModel(try source(), workspace)
    let before = await demo.daemon.bots.count
    await model.start()
    #expect(model.offer?.bot == FakeBots.airfare && model.name == "Airfare Searcher")
    #expect(model.offer?.warnings.isEmpty == false)
    #expect(await demo.daemon.newBots.waiting == nil, "a look asks for nothing")
    let look = try #require(await demo.daemon.seen.last { $0.path == "/shared-bots/preview" })
    let asked = try JSONDecoder().decode(JSONObject.self, from: look.body)
    #expect(asked.keys.sorted() == ["text"], "with an id the Mac would keep its answer")

    let body = try #require(await model.ask())
    #expect(await demo.daemon.bots.count == before, "nothing is there without a signature")
    #expect(await model.finish() == nil)
    #expect(model.problem?.hasPrefix("Not added yet.") == true)

    await sign(body, workspace)
    guard case .thread(let thread)? = await model.finish() else {
      Issue.record("No talk with the new bot")
      return
    }
    #expect(await demo.daemon.bots.contains { $0.slug == "airfare-searcher" })
    #expect(await demo.daemon.threads.contains { $0.id == thread && $0.bot == "airfare-searcher" })
  }

  /// Its own name gives way by itself. One that the owner wrote is never changed without a word.
  @Test func aTakenNameIsAskedAboutOnlyWhenTheOwnerWroteIt() async throws {
    let (demo, workspace) = try await open()
    let taken = try #require(await demo.daemon.bots.first).name
    let model = SharedBotModel(try source(), workspace)
    await model.start()
    model.wish.name = taken
    #expect(await model.ask() == nil)
    #expect(model.freeName == "\(taken) 2" && model.problem != nil && !model.canAdd)
    model.wish.name = try #require(model.freeName)
    #expect(model.problem == nil && model.canAdd)
    #expect(await model.ask() != nil)
    let sent = try #require(await demo.daemon.seen.last { $0.path == "/shared-bots" })
    let asked = try JSONDecoder().decode(SharedBotAddRequest.self, from: sent.body)
    #expect(asked.name == "\(taken) 2")

    let other = SharedBotModel(try source(), workspace)
    await other.start()
    #expect(await other.ask() != nil)
    let plain = try #require(await demo.daemon.seen.last { $0.path == "/shared-bots" })
    let unnamed = try JSONDecoder().decode(SharedBotAddRequest.self, from: plain.body)
    #expect(unnamed.name == nil)
  }

  @Test func whatIsNoSharedBotIsSaidAndAnotherCanBeTaken() async throws {
    let (_, workspace) = try await open()
    let model = SharedBotModel(nil, workspace)
    await model.start()
    #expect(model.offer == nil && model.problem == nil)
    await model.take("Shall we have dinner?")
    #expect(model.offer == nil && model.problem?.contains("no shared bot") == true)
    #expect(await model.ask() == nil)
    await model.take("Look at this one:\n\(FakeBots.link)")
    #expect(model.offer != nil && model.problem == nil)
    model.forget()
    await model.start()
    #expect(model.offer == nil, "the one that was put away does not come back")
  }

  @Test func aNameHasToFit() async throws {
    let (_, workspace) = try await open()
    let model = SharedBotModel(try source(), workspace)
    await model.start()
    model.wish.name = "  "
    #expect(!model.canAdd)
    model.wish.name = String(repeating: "a", count: SharedBotModel.longestName + 1)
    #expect(model.nameIsTooLong && !model.canAdd)
  }
}
