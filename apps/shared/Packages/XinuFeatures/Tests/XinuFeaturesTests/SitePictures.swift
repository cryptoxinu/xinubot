import Foundation
import Look
import SwiftUI
import Testing
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// Every state of a sign-in at a site beside the pictures of it in `Pictures`. How to take them anew stands at
/// `LookPicture`.
@MainActor @Suite struct SitePictures {
  private typealias Scene = SiteScene

  /// Text on the Mac has one size.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, _ view: some View, hasField: Bool = false
  ) {
    let problems = LookPicture.check(
      view.padding(.vertical, Space.l), "\(name)-\(size == .large ? "usual" : "largest")",
      size: size, hasField: hasField)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  /// All that the sheet says and offers, without its scrolling.
  private func sheet(_ flow: SiteSignInFlow) -> some View {
    // The time stands still for a picture.
    if let until = flow.until {
      let still = until.addingTimeInterval(-112)
      flow.now = { still }
    }
    let parts = SiteSignInParts(flow: flow)
    return VStack(spacing: Space.m) {
      parts.words
      VStack(spacing: Space.ten) { parts.buttons }.padding(.top, Space.page)
    }
    .foregroundStyle(Tint.ink).multilineTextAlignment(.center)
    .padding(.horizontal, Space.page)
  }

  // MARK: The sheet

  @Test(arguments: Self.sizes) func opening(size: DynamicTypeSize) async throws {
    expectAlike("site-opening", size, sheet(try await Scene().flow()))
  }

  @Test(arguments: Self.sizes) func theFirstTime(size: DynamicTypeSize) async throws {
    let flow = await (try await Scene { $0.isNew = true }).opened()
    #expect(flow.page == .fields)
    expectAlike("site-first", size, sheet(flow), hasField: true)
  }

  /// It is filled in, and the Mac can keep it.
  @Test(arguments: Self.sizes) func aKnownSite(size: DynamicTypeSize) async throws {
    let flow = await (try await Scene { $0.canKeep = true }).opened()
    (flow.username, flow.password) = (Scene.name, Scene.word)
    expectAlike("site-known", size, sheet(flow), hasField: true)
  }

  @Test(arguments: Self.sizes) func aWrongPassword(size: DynamicTypeSize) async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.submit(flow, "another-one")
    try await eventually("the fields are back") { flow.page == .fields }
    expectAlike("site-wrong", size, sheet(flow), hasField: true)
  }

  @Test(arguments: Self.sizes) func theCode(size: DynamicTypeSize) async throws {
    let scene = try await Scene { $0.code = Scene.code }
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.page == .code)
    expectAlike("site-code", size, sheet(flow), hasField: true)
  }

  @Test(arguments: Self.sizes) func theSiteIsAsked(size: DynamicTypeSize) async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.demo.daemon.turn { $0.holdsAnswer = "/accounts/\(scene.ask.account)/fill" }
    let ends = Task { await scene.submit(flow) }
    try await eventually("it is asked") { flow.isSent && flow.page == .sending }
    expectAlike("site-asking", size, sheet(flow))
    try await eventually("it waits") { await scene.demo.daemon.waiting == 1 }
    await scene.demo.daemon.letGo()
    await ends.value
  }

  @Test(arguments: Self.sizes) func faceIDWasClosed(size: DynamicTypeSize) async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    scene.closesFaceID()
    await scene.submit(flow)
    #expect(flow.page == .signature)
    expectAlike("site-signature", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func itWorked(size: DynamicTypeSize) async throws {
    let scene = try await Scene()
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.said?.offer == .signedIn)
    expectAlike("site-done", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func theTimeIsOver(size: DynamicTypeSize) async throws {
    let flow = await (try await Scene { $0.lasts = 1 }).opened()
    try await eventually("over") { flow.said?.words == SiteWords.timeOver }
    expectAlike("site-over", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func theSiteIsAnother(size: DynamicTypeSize) async throws {
    let flow = await (try await Scene { $0.page = "https://other.example/login" }).opened()
    #expect(flow.said?.words == SiteWords.elsewhere)
    expectAlike("site-changed", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func theMacCannotTell(size: DynamicTypeSize) async throws {
    let scene = try await Scene { $0.hasNoName = true }
    let flow = await scene.opened()
    await scene.submit(flow)
    #expect(flow.said?.offer == .done)
    expectAlike("site-confirm", size, sheet(flow))
  }

  @Test(arguments: Self.sizes) func whoseAccountItIs(size: DynamicTypeSize) async throws {
    let flow = try await Scene().flow { $0.isDone = true }
    #expect(flow.page == .same)
    expectAlike("site-same", size, sheet(flow))
  }

  // MARK: The card

  @Test(arguments: Self.sizes) func theCard(size: DynamicTypeSize) {
    let now = Date(timeIntervalSince1970: 1_798_800_000)
    let samples = Samples(now: now)
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let card = CardFrame(
      card: samples.card(Samples.site()), status: CardStatus(state: .open, now: now),
      bot: BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato), stage: stage)
    expectAlike("site-card", size, card.padding(.horizontal, Space.l))
  }

  // MARK: Connections

  private func connections() async throws -> ConnectionsScene {
    try await ConnectionsScene(DemoConnections.sites, in: .scene("sites"))
  }
  /// A whole sheet in the room that it has. At the largest letters its buttons come after the words.
  private func page(_ view: some View, _ size: DynamicTypeSize, high: CGFloat) -> some View {
    view.frame(height: size == .large ? high : 1_700)
  }

  /// Two accounts of one shop, and a club that signed the bot out.
  @Test(arguments: Self.sizes) func severalAccounts(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let rows = VStack(alignment: .leading, spacing: 0) {
      ForEach(scene.model.connected, id: \.id) {
        ConnectedRow(row: $0, model: scene.model) { _, _, _ in }
      }
    }
    expectAlike("sites-rows", size, rows)
  }

  @Test(arguments: Self.sizes) func oneAccount(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let sheet = ConnectionSheet(flow: scene.flow(.detail, id: DemoConnections.shop))
    expectAlike("sites-detail", size, page(sheet, size, high: 620), hasField: true)
  }

  @Test(arguments: Self.sizes) func aLostAccount(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let sheet = ConnectionSheet(flow: scene.flow(.detail, id: DemoConnections.club))
    expectAlike("sites-lost", size, page(sheet, size, high: 620), hasField: true)
  }

  @Test(arguments: Self.sizes) func addingOne(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let sheet = ConnectionSheet(flow: scene.flow(.service(AddSite.service)))
    expectAlike("sites-add", size, page(sheet, size, high: 520), hasField: true)
  }

  /// The Mac did not take the address, and says so on the same page.
  @Test(arguments: Self.sizes) func anAddressThatIsNotTaken(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let flow = scene.flow(.service(AddSite.service))
    flow.miss(SiteWords.noAddress)
    expectAlike(
      "sites-refused", size, page(ConnectionSheet(flow: flow), size, high: 560), hasField: true)
  }

  @Test(arguments: Self.sizes) func whoMayUseIt(size: DynamicTypeSize) async throws {
    let scene = try await connections()
    let bots = await scene.workspace.botNames(in: "personal")
    let sheet = SiteBotsPage(flow: scene.flow(.bots, id: DemoConnections.shop), bots: bots)
    expectAlike("sites-bots", size, page(sheet, size, high: 520), hasField: true)
  }
}
