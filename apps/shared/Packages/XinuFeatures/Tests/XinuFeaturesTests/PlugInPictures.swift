import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// The pages of the plug-ins, and the search in the conversations of Slack, beside the pictures of them in `Pictures`.
/// How to take them anew stands at `LookPicture`.
@MainActor @Suite struct PlugInPictures {
  /// Text on the Mac has one size.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ view: some View,
    hasField: Bool = false, hasMenu: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: hasField, hasMenu: hasMenu)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  // MARK: The plug-ins

  private struct Scene {
    let demo: Demo
    let workspace: Workspace
    let model: PlugInsModel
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
    return Scene(demo: demo, workspace: workspace, model: model)
  }

  /// The one of the garden, installed, with these of its parts turned on.
  private func installed(on: Set<String>) -> ExtensionShown {
    var one = FakePlugIns.garden
    (one.state, one.proposalId) = (.installed, nil)
    one.items = one.items.map { item in
      guard case .skill(var skill) = item else { return item }
      skill.enabled = on.contains(skill.name)
      return .skill(skill)
    }
    return one
  }

  private func page(_ one: ExtensionShown, _ scene: Scene) -> some View {
    VStack(spacing: Space.xl) {
      PlugInView(one: one, model: scene.model, open: { _ in }, remove: {})
      StepButtons {
        PlugInButtons(one: one, model: scene.model, open: { _ in }, decline: { _ in })
      }
    }
  }

  @Test(arguments: Self.sizes) func theList(size: DynamicTypeSize) async throws {
    var bread = installed(on: [])
    (bread.id, bread.name) = ("bread", "Bread at Home")
    bread.description = "Plans a loaf back from the hour you want to eat it."
    var letters = FakePlugIns.off("same_files")
    (letters.id, letters.name) = ("letters", "Letters")
    letters.description = "Writes to offices in the tone they answer to."
    let scene = try await opened([FakePlugIns.garden, bread, letters])
    expectAlike(
      "plug-ins", size,
      VStack(spacing: Space.xl) {
        PlugInRows(model: scene.model) { _ in }
        StepButtons { Pill("Add a plug-in", size: .large, id: "add") {} }
      })
  }

  @Test(arguments: Self.sizes) func aNewOne(size: DynamicTypeSize) async throws {
    let scene = try await opened([FakePlugIns.garden])
    expectAlike("plug-in-new", size, page(FakePlugIns.garden, scene))
  }

  @Test(arguments: Self.sizes) func oneThatIsOn(size: DynamicTypeSize) async throws {
    let scene = try await opened()
    var one = installed(on: ["sowing", "watering"])
    one.previousDigest = one.digest
    expectAlike("plug-in-on", size, page(one, scene), hasMenu: true)
  }

  @Test(arguments: Self.sizes) func oneThatIsStillOff(size: DynamicTypeSize) async throws {
    let scene = try await opened()
    expectAlike("plug-in-off", size, page(installed(on: []), scene), hasMenu: true)
  }

  @Test(arguments: Self.sizes) func aNewVersion(size: DynamicTypeSize) async throws {
    let scene = try await opened()
    expectAlike("plug-in-update", size, page(FakePlugIns.withUpdate, scene), hasMenu: true)
  }

  @Test(arguments: Self.sizes) func oneWithOtherFiles(size: DynamicTypeSize) async throws {
    let scene = try await opened()
    expectAlike("plug-in-gone", size, page(FakePlugIns.off("same_files"), scene))
  }

  @Test(arguments: Self.sizes) func theTechnicalDetails(size: DynamicTypeSize) {
    expectAlike(
      "plug-in-details", size,
      VStack(alignment: .leading, spacing: Space.s) { PlugInDetails(one: FakePlugIns.withUpdate) }
        .padding(.horizontal, Space.page))
  }

  // MARK: The way to a new one

  private func adding(_ model: AddPlugInModel) -> some View {
    VStack(spacing: Space.xl) {
      AddPlugInView(model: model)
      StepButtons { AddPlugInButtons(model: model, pick: {}, ask: {}, open: { _ in }) }
    }
  }

  @Test(arguments: Self.sizes) func aLink(size: DynamicTypeSize) async throws {
    let model = AddPlugInModel(try await opened().workspace, pause: .milliseconds(1))
    expectAlike("plug-in-add", size, adding(model), hasField: true)
    model.link = "github.com/example/garden"
    expectAlike("plug-in-add-link", size, adding(model), hasField: true)
  }

  @Test(arguments: Self.sizes) func aLinkWithTwoMeanings(size: DynamicTypeSize) async throws {
    let scene = try await opened()
    await scene.demo.daemon.turn {
      $0.plugIns.meanings = [("feature/beans", nil), ("feature", "beans")]
    }
    let model = AddPlugInModel(scene.workspace, pause: .milliseconds(1))
    model.link = "https://github.com/example/garden/tree/feature/beans"
    await model.fetch()
    expectAlike("plug-in-which", size, adding(model))
  }

  // MARK: The conversations of Slack

  /// More of them than the first list holds.
  private func slack() async throws -> ConnectionFlow {
    let scene = try await ConnectionsScene(in: .scene("connections_chat"))
    let flow = scene.flow(.detail, id: DemoConnections.chat, clock: StillClock())
    await flow.lookAtConversations()
    let all = scene.demo.connections.turn { $0.conversations[DemoConnections.chat] ?? [] }
    flow.conversations = ConversationChoices(all, incomplete: true)
    return flow
  }

  private func conversations(_ flow: ConnectionFlow, _ words: String) -> some View {
    ConversationsView(flow: flow, words: words).padding(.horizontal, Space.page)
  }

  @Test(arguments: Self.sizes) func moreThanFit(size: DynamicTypeSize) async throws {
    expectAlike(
      "slack-list", size, conversations(try await slack(), ""), hasField: true, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func whileSlackIsSearched(size: DynamicTypeSize) async throws {
    let flow = try await slack()
    let search = Task { await flow.search("re") }
    try await eventually("Slack is asked") { flow.isSearching }
    expectAlike("slack-search", size, conversations(flow, "re"), hasField: true, hasMenu: true)
    search.cancel()
    await search.value
  }
}

/// Its time does not pass, so what waits is drawn waiting. Only who cancels gets on.
private struct StillClock: Clock {
  var now: ContinuousClock.Instant { ContinuousClock.now }
  var minimumResolution: Duration { .zero }
  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    try await ContinuousClock().sleep(until: ContinuousClock.now + .seconds(3600))
  }
}
