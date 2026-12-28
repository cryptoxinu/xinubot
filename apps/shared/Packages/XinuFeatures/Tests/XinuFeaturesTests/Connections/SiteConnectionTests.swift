import Foundation
import SwiftUI
import Testing
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Accounts at sites among the connections (L36 with R-619).
@MainActor @Suite struct SiteConnectionTests {
  private func sites() async throws -> ConnectionsScene {
    try await ConnectionsScene(in: .scene("sites"))
  }
  private func body(_ seen: Seen?) throws -> JSONObject {
    try JSONDecoder().decode(JSONObject.self, from: try #require(seen).body)
  }

  /// The Mac does not name sites while its switch is off, and then nothing of the app does.
  @Test func withoutTheSwitchThereIsNoWayIn() async throws {
    let scene = try await ConnectionsScene()
    #expect(scene.model.site == nil)
    #expect(!scene.model.found("site").contains { $0.id == AddSite.service })
    #expect((scene.model.connected + scene.model.unfinished).filter(\.isSite).isEmpty)
    let flow = scene.flow(.service(AddSite.service))
    #expect(flow.notThere != nil)
  }

  @Test func theRowsSayWhoIsThereAndWhatIsWrong() async throws {
    let scene = try await sites()
    let rows = scene.model.connected.filter(\.isSite)
    #expect(rows.map(\.label) == ["sam@example.com", "alex@example.com", "club.example"])
    #expect(scene.model.name(rows[0]) == "shop.example")
    let shop = scene.flow(.detail, id: DemoConnections.shop)
    #expect(ConnectionWords.state(rows[0], shop) == SiteWords.signedIn)
    #expect(rows[2].next == .liveView && rows[2].words == .needsYou)
  }

  // MARK: Adding one

  @Test(arguments: [
    ("shop.example", "shop.example"), (" https://Shop.example/login?a=b ", "shop.example"),
    ("https://shop.example:8443", "shop.example:8443"),
  ])
  func anAddressIsTakenAsItIsTyped(words: String, shown: String) {
    #expect(AddSite.site(words)?.shown == shown)
  }

  @Test(arguments: [
    "", "shop", "http://shop.example", "sam@shop.example", "my shop.example", "ftp://shop.example",
    "shop.example.",
  ])
  func whatIsNoSiteIsNotSent(words: String) { #expect(AddSite.site(words) == nil) }

  @Test func aNewSiteLeadsToItsPage() async throws {
    let scene = try await sites()
    let flow = scene.flow(.service(AddSite.service))
    await flow.add(
      .object(["address": .string("https://club.example")]), named: "The club", to: "personal",
      of: AddSite.service)
    let sent = try body(await scene.asked("/accounts").last)
    #expect(sent["service"] == .string("site.address") && sent["label"] == .string("The club"))
    #expect(sent["definition"] == .object(["address": .string("https://club.example")]))
    let id = try #require(flow.id)
    #expect(try body(await scene.asked("/\(id)/reauth").last)["mode"] == .string("sign_in"))
    #expect(flow.isDone)
    let ask = try await opened(flow, scene)
    // The card says whose page it is. Its path comes with the page itself.
    #expect(ask.account == id && ask.site.address == "https://club.example")
  }

  /// The way to the sheet that signs in, taken as the sheet of the connections goes.
  private func opened(_ flow: ConnectionFlow, _ scene: ConnectionsScene) async throws -> SiteAsk {
    flow.closed()
    try await eventually("the sheet") { scene.stage.surface != nil }
    let surface = try #require(scene.stage.surface)
    #expect(surface.surface == SiteSignInSurface.id)
    return try #require(SiteAsk(surface.parameters))
  }

  /// The Mac says what is wrong on the same page, so that nothing is typed twice.
  @Test func aRefusedAddressIsSaidWhereItWasTyped() async throws {
    let scene = try await sites()
    let flow = scene.flow(.service(AddSite.service))
    await flow.add(
      .object(["address": .string("http://shop.example")]), named: nil, to: "personal",
      of: AddSite.service)
    #expect(flow.page == .service(AddSite.service))
    #expect(flow.missing?.isEmpty == false)
    #expect(await scene.asked("/reauth").isEmpty)
  }

  @Test func aSecondAccountHasARowOfItsOwn() async throws {
    let scene = try await sites()
    let before = scene.model.connected.filter(\.isSite).count
    let flow = scene.flow(.detail, id: DemoConnections.shop)
    flow.show(.service(AddSite.service))
    await flow.add(
      .object(["address": .string("https://shop.example")]), named: nil, to: "personal",
      of: AddSite.service)
    #expect(flow.id != DemoConnections.shop)
    await scene.model.load()
    #expect(scene.model.connected.filter(\.isSite).count == before)
    let made = try #require(scene.model.unfinished.first { $0.isSite })
    #expect(ConnectionWords.state(made, flow) == SiteWords.nobody)
  }

  // MARK: Signing in again

  @Test func aLostSignInLeadsToItsPage() async throws {
    let scene = try await sites()
    let flow = scene.flow(.detail, id: DemoConnections.club)
    await flow.repair()
    let ask = try await opened(flow, scene)
    #expect(ask.account == DemoConnections.club)
    // The same page comes back while it waits.
    let again = scene.flow(.detail, id: DemoConnections.club)
    await again.repair()
    scene.stage.surface = nil
    #expect(try await opened(again, scene).card == ask.card)
  }

  /// A browser that starts takes longer than one request lasts. The same request asks again, and one page opens.
  @Test func aPageThatOpensSlowlyIsWaitedFor() async throws {
    let scene = try await sites()
    await scene.demo.daemon.turn { $0.lostRoutes["/reauth"] = 2 }
    let flow = scene.flow(.detail, id: DemoConnections.club)
    await flow.repair()
    _ = try await opened(flow, scene)
    let asked = await scene.asked("/reauth")
    #expect(asked.count == 3 && Set(asked.map(\.body)).count == 1)
  }

  /// Whoever does not wait for it is not surprised by a sheet later.
  @Test func aCancelledWaitOpensNothing() async throws {
    let scene = try await sites()
    await scene.demo.daemon.turn {
      $0.holdsAnswer = "/accounts/\(DemoConnections.club)/reauth"
    }
    let flow = scene.flow(.detail, id: DemoConnections.club)
    let opening = Task { await flow.repair() }
    try await eventually("it waits") { await scene.demo.daemon.waiting == 1 }
    #expect(flow.isOpeningSite)
    flow.close()
    flow.closed()
    await scene.demo.daemon.letGo()
    await opening.value
    #expect(scene.stage.surface == nil)
  }

  @Test(arguments: ["no_chat", "paused"])
  func whyNoPageOpensIsSaidByTheMac(reason: String) async throws {
    let scene = try await sites()
    let words = "Write to a bot first. The page opens in that chat."
    await scene.demo.daemon.turn {
      $0.refusals["/accounts/\(DemoConnections.club)/reauth"] = ErrorBody(
        code: .conflict, message: words, retryable: false, details: ["reason": .string(reason)])
    }
    let flow = scene.flow(.detail, id: DemoConnections.club)
    await flow.repair()
    #expect(flow.page == .trouble(.init(sentence: words, act: nil)))
  }

  /// From the row to the end: the row says afterwards that somebody is signed in.
  @Test func theRowIsWellAfterwards() async throws {
    let scene = try await sites()
    let flow = scene.flow(.detail, id: DemoConnections.club)
    await flow.repair()
    let ask = try await opened(flow, scene)
    let signIn = SiteSignInFlow(ask, workspace: scene.workspace, stage: scene.stage)
    await signIn.begin()
    #expect(signIn.address?.shown == "club.example")
    (signIn.username, signIn.password) = (SiteScene.name, SiteScene.word)
    await signIn.submit()
    #expect(signIn.said?.offer == .signedIn)
    await scene.model.load()
    #expect(scene.model.row(DemoConnections.club)?.words == .working)
  }

  @Test func aRefusedPasswordAsksForNoKey() async throws {
    let row = DemoConnections.account("acc_1", "club.example") {
      ($0.words, $0.reason, $0.next) = (.needsYou, "key_rejected", .liveView)
    }
    let scene = try await ConnectionsScene([row], in: .scene("sites"))
    let words = ConnectionWords.state(row, scene.flow(.detail, id: "acc_1"))
    #expect(words == "club.example did not take the last password. Sign in to carry on.")
  }

  // MARK: Who may use it

  private func picked(_ scene: ConnectionsScene, _ bots: [Slug]) async -> ConnectionFlow {
    let flow = scene.flow(.bots, id: DemoConnections.shop)
    await flow.allow(bots: bots)
    return flow
  }

  @Test func fewerBotsCountAtOnce() async throws {
    let scene = try await sites()
    let flow = await picked(scene, [])
    #expect(flow.page == .detail && !flow.isDone)
    #expect(flow.row?.bots.isEmpty == true)
  }

  @Test func moreBotsTakeASignature() async throws {
    let scene = try await sites()
    let other = try #require(
      await scene.workspace.botNames(in: "personal").keys.first { $0 != "poppy" })
    let flow = await picked(scene, ["poppy", other])
    let sent = try body(await scene.asked("/policy/pending").last)
    #expect(
      sent["items"]
        == .array([
          .object([
            "kind": .string("thing_setting"),
            "key": .string("browser.account.\(DemoConnections.shop)"),
            "value": .array([.string("poppy"), .string(other)]),
          ])
        ]))
    // Nothing changes before the owner has signed, on the one sheet that signs.
    #expect(flow.isDone && flow.row?.bots == ["poppy"])
    flow.closed()
    try await eventually("the signature") { scene.stage.signing != nil }
  }
}
