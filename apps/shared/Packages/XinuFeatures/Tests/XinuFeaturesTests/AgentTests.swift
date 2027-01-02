import Foundation
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The agent that a bot is kept to, and how sparing it is, on its page and for a new one (R-736).
@MainActor @Suite struct AgentTests {
  private static let plan = "acc_openai"

  private func opened(
    _ bot: Slug
  ) async throws -> (demo: Demo, workspace: Workspace, stage: Stage, editor: BotEditor) {
    let (demo, workspace) = try await open(.scene("quiet"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let editor = BotEditor(bot, workspace: workspace, stage: stage)
    await editor.read()
    return (demo, workspace, stage, editor)
  }

  private func sent(_ demo: Demo, _ path: String) async throws -> [JSONObject] {
    try await demo.daemon.seen.filter { $0.method == "POST" && $0.path == path }
      .map { try JSONDecoder().decode(JSONObject.self, from: $0.body) }
  }

  @Test func aBotIsKeptToOneAgentAndLetGoAgain() async throws {
    let (demo, _, stage, editor) = try await opened("mara")
    #expect(editor.agent == AgentWish(), "nobody chose anything for it")
    await editor.take(AgentWish(only: AgentOnly(profile: Self.plan)))
    #expect(stage.problem == nil)
    #expect(editor.agent == AgentWish(only: AgentOnly(profile: Self.plan)))
    #expect(
      AgentWords.picked(editor.agent?.only, in: editor.models) == "only OpenAI (ChatGPT plan)")
    await editor.take(AgentWish())
    #expect(editor.agent?.only == nil)
    let bodies = try await sent(demo, "/models/agent")
    #expect(bodies.map { $0["bot"] } == [.string("mara"), .string("mara")])
    #expect(bodies.first?["only"] == .object(["profile": .string(Self.plan)]))
    #expect(bodies.last?["only"] == .null, "any agent again is said, and not left out")
  }

  /// Nobody stands in until the owner says so, and another bot keeps what it has.
  @Test func whoStandsInAndWhatIsSpareIsChosenForEachBot() async throws {
    let (demo, workspace, stage, editor) = try await opened("mara")
    var wish = AgentWish(only: AgentOnly(profile: Self.plan))
    await editor.take(wish)
    let first = try await sent(demo, "/models/agent").last
    #expect(first?["elsewhere"] == .bool(false))
    (wish.elsewhere, wish.efficient) = (true, true)
    await editor.take(wish)
    #expect(editor.agent == wish)
    let other = BotEditor("poppy", workspace: workspace, stage: stage)
    await other.read()
    #expect(other.agent == AgentWish())
  }

  @Test func theSameChoiceIsNotSentAgain() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    await editor.take(AgentWish())
    let bodies = try await sent(demo, "/models/agent")
    #expect(bodies.isEmpty)
  }

  /// What the Mac refuses changes nothing, and the owner reads why.
  @Test func anAgentThatMayNotBeUsedIsRefused() async throws {
    let (_, _, stage, editor) = try await opened("mara")
    await editor.take(AgentWish(only: AgentOnly(profile: "acc_ambient")))
    #expect(stage.problem != nil && editor.agent == AgentWish())
  }

  @Test func anAgentThatIsOutSaysSo() async throws {
    let (demo, _, _, editor) = try await opened("mara")
    await editor.take(AgentWish(only: AgentOnly(profile: Self.plan)))
    let only = try #require(editor.agent?.only)
    #expect(AgentWords.out(only, in: editor.models) == nil)
    demo.models.turn { $0.signIns[1].state = .lost }
    await editor.read()
    #expect(
      AgentWords.out(only, in: editor.models) == "OpenAI (ChatGPT plan): Needs a new sign-in.")
    demo.models.turn { _ = $0.signIns.remove(at: 1) }
    await editor.read()
    #expect(
      AgentWords.out(only, in: editor.models) == "This sign-in is gone. Choose another agent.")
    #expect(AgentWords.picked(only, in: editor.models) == "a sign-in that is gone")
  }

  @Test func oneModelOfAnAgentIsNamed() async throws {
    let (_, _, _, editor) = try await opened("mara")
    let found = AgentWords.models(of: "acc_claude", in: editor.models)
    #expect(!found.contains { $0.name == "Opus 5.1" }, "older versions stay in the picker")
    let opus = try #require(found.first { $0.name == "Opus 5.6" })
    let only = AgentOnly(
      profile: "acc_claude", provider: opus.ref.provider, model: opus.ref.model)
    #expect(AgentWords.picked(only, in: editor.models) == "only Opus 5.6 of Claude key")
    #expect(AgentWords.picked(nil, in: editor.models) == AgentWords.any)
  }

  /// On its card the agent takes the place of "Automatic", as only the models of that one are left to choose from.
  @Test func theCardOfABotNamesItsAgent() async throws {
    let (_, _, _, editor) = try await opened("mara")
    #expect(PickerWords.short(editor.models) == "Automatic")
    await editor.take(AgentWish(only: AgentOnly(profile: Self.plan)))
    #expect(PickerWords.short(editor.models) == "OpenAI (ChatGPT plan)")
  }

  @Test func aNewBotBeginsWithItsAgent() async throws {
    let (demo, workspace) = try await open()
    var wish = Maker.Wish()
    (wish.name, wish.job) = ("Pantry", "Plan dinners for the week.")
    _ = try #require(await NewBotModel(workspace).ask(for: wish, from: nil))
    let first = try await sent(demo, "/bots").last
    let plain = try #require(first)
    #expect(plain["only"] == nil && plain["elsewhere"] == nil && plain["efficient"] == nil)
    wish.agent = AgentWish(only: AgentOnly(profile: Self.plan), efficient: true)
    _ = try #require(await NewBotModel(workspace).ask(for: wish, from: nil))
    let second = try await sent(demo, "/bots").last
    let kept = try #require(second)
    #expect(kept["only"] == .object(["profile": .string(Self.plan)]))
    #expect(kept["elsewhere"] == nil && kept["efficient"] == .bool(true))
  }
}
