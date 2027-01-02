import Foundation
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuRooms
import XinuSync

@testable import Look
@testable import XinuCards
@testable import XinuFeatures

/// The main pages of the app as whole pages, beside the pictures of them in `Pictures` (section 9 of SWIFT-MAPPING.md).
/// The invented talks are those of one afternoon. How to take the pictures anew stands at `LookPicture`.
@MainActor @Suite(.serialized) struct PagePictures {
  /// Tuesday, 29 December 2026, at 14:12. The seconds leave a page half a minute to be drawn in the same one.
  nonisolated private static let afternoon = Date(timeIntervalSince1970: 1_798_553_540)

  /// The app open on some talks, and all that it reads by itself.
  @MainActor private final class Scene {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage
    let roster: RosterModel
    let rooms: RoomsModel
    let kept: KeptViewsModel
    private var following: [Task<Void, Never>] = []

    init(_ scenario: Demo.Scenario) async throws {
      (demo, workspace) = try await open(scenario)
      let stage = Stage(host: workspace, catalog: Catalog(registrations))
      self.stage = stage
      roster = RosterModel(workspace: workspace)
      rooms = RoomsModel(host: workspace)
      kept = KeptViewsModel(stage: stage)
      following = [
        Task { [roster] in await roster.follow() }, Task { [rooms] in await rooms.follow() },
        Task { [kept] in await kept.follow() },
      ]
      try await eventually("the bots are here") { roster.isKnown && !roster.faces.isEmpty }
      await roster.access.load()
    }

    func end() { for task in following { task.cancel() } }

    func page(_ place: XinuFeatures.Place) -> some View {
      around(
        PlaceView(
          place: place, workspace: workspace, stage: stage, roster: roster, rooms: rooms,
          go: { _ in }, replace: { _ in }, back: {}))
    }

    func around(_ page: some View) -> some View {
      page.environment(demo.client).environment(workspace.secrets).environment(rooms)
        .environment(kept).environment(\.botFaces, roster.faces)
    }
  }

  private func at(_ work: @MainActor () async throws -> Void) async throws {
    let begun = Date()
    let now: @Sendable () -> Date = { Self.afternoon + Date().timeIntervalSince(begun) }
    try await SampleTime.$now.withValue(now) { try await work() }
  }

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, height: CGFloat = 852, _ page: some View
  ) async {
    let window =
      Size.target == Size.touch
      ? CGSize(width: 393, height: height)
      : CGSize(width: Size.Mac.page, height: max(height, Size.Mac.window.height))
    let problems = await LookPicture.checkPage(
      page, LookSizes.name("page-\(name)", size), window: window, size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  // MARK: One page

  @Test(
    .enabled(if: Size.target == Size.touch, "a page of the phone; runs on GitHub's Mac"),
    arguments: LookSizes.all)
  func theBots(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike(
        "roster", size,
        scene.around(
          RosterScreen(model: scene.roster, rooms: scene.rooms, stage: scene.stage) { _ in }))
    }
  }

  @Test(arguments: LookSizes.all) func aTalk(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.talk"))
      defer { scene.end() }
      let talk = try #require(scene.roster.entry("poppy")?.toOpen)
      // As tall as the talk: the soft edge under the header, where words of a longer one go, is in no picture.
      await expectAlike(
        "chat", size, height: size.isAccessibilitySize ? 2400 : 852, scene.page(.thread(talk.id)))
    }
  }

  @Test(arguments: LookSizes.all) func aBot(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike("bot", size, height: 1500, scene.page(.bot("poppy")))
    }
  }

  @Test(arguments: LookSizes.all) func you(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      // The phone has more cards, and the last of them is the phone itself.
      await expectAlike(
        "you", size, height: Size.target == Size.touch ? 1920 : 1800, scene.page(.you))
    }
  }

  @Test(arguments: LookSizes.all) func theModels(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike("models", size, height: 1800, scene.page(.models))
    }
  }

  @Test(arguments: LookSizes.all) func whatNeedsYou(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike("needs-you", size, scene.page(.inbox))
    }
  }

  @Test(arguments: LookSizes.all) func theConnections(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("connections"))
      defer { scene.end() }
      let place = XinuFeatures.Place.surface(SurfaceRoute(surface: ConnectionsSurface.id))
      await expectAlike("connections", size, height: 1500, scene.page(place))
    }
  }

  @Test(arguments: LookSizes.all) func theIdeas(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike("ideas", size, scene.page(.surface(IdeasSurface.route())))
    }
  }

  @Test(arguments: LookSizes.all) func theRoutines(size: DynamicTypeSize) async throws {
    try await at {
      let host = HarnessHost()
      host.answers["/automations"] = try JSONEncoder().encode(
        Samples.routines(now: SampleTime.now()))
      let model = RoutinesModel(
        bot: nil, stage: Stage(host: host, catalog: Catalog(registrations)), now: SampleTime.now)
      await model.load()
      try #require(model.isLoaded && !model.routines.isEmpty)
      let faces = [
        BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
        BotFace(slug: "atlas", name: "Atlas", shape: .drop, colour: .teal),
      ]
      await expectAlike(
        "routines", size, height: 1200, RoutinesPage(model).environment(\.botFaces, faces))
    }
  }

  @Test(arguments: LookSizes.all) func theTrackers(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.tracker)
      defer { scene.end() }
      await expectAlike("trackers", size, scene.page(.surface(TrackersSurface.route())))
    }
  }

  @Test(arguments: LookSizes.all) func aComputer(size: DynamicTypeSize) async throws {
    try await at {
      let scene = try await Scene(.scene("mac.work"))
      defer { scene.end() }
      await expectAlike(
        "computers", size, scene.page(.surface(SurfaceRoute(surface: ComputersSurface.id))))
      await expectAlike(
        "computer", size, scene.page(.surface(ComputerSurface.route(DemoComputers.booking))))
    }
  }

  // MARK: The first minutes

  @Test(
    .enabled(if: Size.target == Size.touch, "a page of the phone; runs on GitHub's Mac"),
    arguments: LookSizes.all)
  func thePairing(size: DynamicTypeSize) async throws {
    try await at {
      let demo = try await Demo(.unpaired, pace: .milliseconds(1))
      await demo.client.start()
      await expectAlike("welcome", size, WelcomeScreen(wasRevoked: false) {})
      await demo.pair(upTo: "digits")
      let pairing = try #require(demo.client.pairing)
      try await eventually("the digits are here") {
        if case .match = pairing.step { true } else { false }
      }
      var screen = PairingScreen(pairing: pairing, scanner: demo.scanner, close: {}) { _ in [] }
      screen.sample = "176677"
      await expectAlike("pairing-digits", size, screen)
      await pairing.answer(match: true)
      try await eventually("both have said yes") { pairing.step == .done }
      await expectAlike("pairing-done", size, screen)
    }
  }

  // MARK: The window of the Mac

  #if os(macOS)
    /// M1 to M8.
    nonisolated private static let windows:
      [(name: String, scene: String, place: String, layer: String?)] =
        [
          ("talk", "mac.talk", "bot.poppy", nil), ("computer", "mac.work", "bot.poppy", "computer"),
          ("needs-you", "mac.work", "inbox", nil), ("can-do", "mac.trip", "can-do.atlas", nil),
          ("bot", "mac.work", "page.poppy", nil), ("choice", "mac.choice", "bot.poppy", nil),
          ("sidebar", "mac.talk", "bot.poppy", "search"), ("you", "mac.work", "you", nil),
        ]

    @Test(arguments: Self.windows)
    func theWindow(name: String, scene: String, place: String, layer: String?) async throws {
      try await at {
        try await window(name, scene, place, layer, Size.Mac.window)
      }
    }

    /// Those that have to give something up when the window is small.
    @Test(
      arguments: Self.windows.filter {
        ["talk", "computer", "can-do", "sidebar"].contains($0.name)
      })
    func theSmallWindow(name: String, scene: String, place: String, layer: String?) async throws {
      try await at {
        try await window("\(name)-small", scene, place, layer, CGSize(width: 900, height: 600))
      }
    }

    @MainActor private final class Way { var isDone = false }

    /// Light and dark each have an app of their own. A desk that was used before opens its talk before the bots are
    /// known, and then the header never learns of the computer.
    private func window(
      _ name: String, _ scene: String, _ place: String, _ layer: String?, _ size: CGSize
    ) async throws {
      for scheme in [ColorScheme.light, .dark] {
        try await window(name, scene, place, layer, size, scheme)
      }
    }

    private func window(
      _ name: String, _ scene: String, _ place: String, _ layer: String?, _ size: CGSize,
      _ scheme: ColorScheme
    ) async throws {
      let (demo, _) = try await open(.scene(scene))
      let desk = Desk()
      let app = AppView(
        client: demo.client, scanner: demo.scanner, desk: desk, extras: demo.screens)
      // The window goes where the picture is as soon as it knows its bots.
      let way = Way()
      let going = Task {
        try await eventually("the window knows its bots") { desk.roster?.faces.isEmpty == false }
        desk.show(place)
        try await Task.sleep(for: .milliseconds(300))
        if let layer { desk.show(layer: layer) }
        way.isDone = true
      }
      defer { going.cancel() }
      let problems = await LookPicture.checkPage(
        app, "window-\(name)", window: size, schemes: [scheme]
      ) { way.isDone }
      #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
    }
  #endif
}
