import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import Testing
import UniformTypeIdentifiers
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import Look
@testable import XinuCardsTesting
@testable import XinuFeatures

/// A bot of the owner's own at Telegram: the set-up as one short way with one signature in it, and the chats after it.
@MainActor @Suite(.serialized) struct TelegramTests {
  private typealias Words = ConnectionWords
  private static let account = "acc_telegram"

  private func root() -> URL {
    var root = URL(filePath: #filePath)
    for _ in 0..<8 { root.deleteLastPathComponent() }
    return root
  }

  private func say(_ flow: ConnectionFlow) throws -> String {
    let at = try #require(flow.row?.step)
    return try #require(flow.service?.guide).steps[at.n - 1].say
  }

  private func does(_ scene: ConnectionsScene, _ telegram: DemoConnections.Telegram) {
    scene.demo.connections.turn { $0.telegram = telegram }
  }

  /// A new one, up to the step where the owner pastes the token.
  private func upToTheToken(_ scene: ConnectionsScene) async throws -> ConnectionFlow {
    let flow = scene.flow(.service("telegram"))
    await flow.connect(to: "personal")
    #expect(flow.page == .guide && flow.row?.step?.n == 1)
    for _ in 0..<3 { await flow.check() }
    #expect(flow.row?.step?.n == 4 && flow.missing == nil)
    return flow
  }

  private func upToTheSignature(_ scene: ConnectionsScene) async throws -> ConnectionFlow {
    let flow = try await upToTheToken(scene)
    await flow.enter(["token": "good-key"])
    #expect(flow.page == .guide && flow.row?.step?.n == 6 && flow.missing == nil)
    return flow
  }

  /// Signs on the one sheet that can, puts it away, and answers the sheet of the connection that comes back by itself.
  private func sign(_ scene: ConnectionsScene, _ flow: ConnectionFlow) async throws
    -> ConnectionFlow
  {
    #expect(flow.isDone)
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    let model = SigningModel(try #require(scene.stage.signing), workspace: scene.workspace) {}
    await model.load()
    guard case .owner(_, let change, _, _) = model.content else {
      Issue.record("nothing to sign is shown")
      return flow
    }
    #expect(change?.contains(try say(flow)) == true, "what is signed is what the step said")
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.isDone)
    let id = try #require(flow.id)
    let signed = scene.demo.connections.turn { $0.rows.first { $0.id == id } }
    #expect(signed?.step?.n == 6 && signed?.next == .signature && signed?.pendingId == nil)
    let checks = await scene.asked("/reauth").count
    let back = try await comesBack(scene, flow)
    #expect(await scene.asked("/reauth").count == checks + 1)
    #expect(back.row?.step?.n == 7 && back.ownPage != nil)
    return back
  }

  private func comesBack(_ scene: ConnectionsScene, _ flow: ConnectionFlow) async throws
    -> ConnectionFlow
  {
    #expect(scene.stage.surface == nil, "one sheet at a time")
    scene.stage.endSigning()
    try await eventually("the way back") { scene.stage.surface != nil }
    let route = try #require(scene.stage.surface)
    let id = try #require(flow.id)
    #expect(route.surface == "connections")
    #expect(route.parameters == ["account": id, "repair": "yes"])
    let back = scene.flow(.detail, id: id)
    await scene.model.load()
    await back.repair()
    return back
  }

  private func upToTheLink(_ scene: ConnectionsScene) async throws -> ConnectionFlow {
    let flow = try await upToTheSignature(scene)
    await flow.signStep(nil)
    return try await sign(scene, flow)
  }

  // MARK: Words

  /// The daemon has the sentences. The invented one of the app says the same, so the pictures show the real ones.
  @Test func everySentenceIsTheOneOfTheDaemon() async throws {
    let words = try ["connectors/telegram/words.ts", "policy/telegram-items.ts"].map {
      try String(contentsOf: root().appending(path: "daemon/src/\($0)"), encoding: .utf8)
    }.joined()
    let service = try #require(try await ConnectionsScene().model.service("telegram"))
    let steps = try #require(service.guide).steps.map(\.say)
    #expect(steps.count == 8)
    #expect(words.contains(try #require(service.note)))
    // The first, the fourth and the fifth stand in the guide itself.
    let guide = try String(
      contentsOf: root().appending(path: "daemon/src/connectors/telegram/guide.ts"),
      encoding: .utf8)
    for say in steps { #expect((words + guide).contains(say), "\(say)") }
    for said in [
      "Nobody has pressed Start yet.", "Messages from now on are read.",
      "Telegram does not know this token. Copy it once more from BotFather and paste it.",
    ] { #expect(words.contains(said), "\(said)") }
  }

  @Test func theLimitsAreSaidBeforeTheFirstTap() async throws {
    let scene = try await ConnectionsScene()
    let service = try #require(scene.model.service("telegram"))
    let before = Words.before(service)
    // All of it, and nothing twice.
    #expect(before.joined(separator: " ") == service.note)
    #expect(before.count == 4)
    #expect(before.allSatisfy { $0.hasSuffix(".") })
    #expect(before.first?.hasPrefix("Needs setup once, about 5 minutes.") == true)
    for limit in [
      "It cannot see older messages or groups.", "for 90 days", "off or paused for over a day",
      "never to one that trains on it or may", "It asks you before every message it sends.",
    ] { #expect(before.contains { $0.contains(limit) }, "\(limit)") }
    #expect(await scene.asked("/accounts").isEmpty)
    // The list is short: what it reads. Of a service that lets no program in it says why.
    #expect(Words.line(service) == "The Telegram chats you choose")
    var closed = service
    closed.available = false
    #expect(Words.line(closed) == service.note)
    // Where a sign-in follows, the set-up is said as before, and a short note stays whole.
    let google = DemoConnections.google(.once)
    #expect(Words.before(google) == [Words.setup(google), google.note].compactMap(\.self))
  }

  @Test func theLastPageSaysWhatIsReadFromNowOn() async throws {
    let telegram = try await ConnectionsScene().model.service("telegram")
    #expect(
      Words.connected("Sam Rivera", "Messages from now on are read.", of: telegram)
        == "Connected. Sam Rivera. Messages from now on are read.")
    #expect(
      Words.connected("a@x.example", "Lunch", of: DemoConnections.google(.done))
        == "Connected. a@x.example. Latest: Lunch.")
  }

  // MARK: The way

  @Test func aWrongTokenIsAskedForOnceMore() async throws {
    let scene = try await ConnectionsScene()
    let flow = try await upToTheToken(scene)
    await flow.enter(["token": "another"])
    #expect(flow.page == .guide && flow.row?.step?.n == 4)
    #expect(flow.missing?.hasPrefix("Telegram does not know this token.") == true)
    await flow.enter(["token": "good-key"])
    #expect(flow.row?.step?.n == 6 && flow.missing == nil)
  }

  @Test func oneSignatureAndTheSheetComesBackWhereItWas() async throws {
    let scene = try await ConnectionsScene()
    let link = try await upToTheLink(scene)
    #expect(await scene.asked("/policy/confirm").count == 1)
    #expect(link.page == .guide && link.row?.step?.n == 7)
    #expect(link.ownPage?.absoluteString == "https://t.me/sams_helper_bot?start=a-link")
    #expect(link.missing == nil, "nothing is missing before the owner had the link")

    await link.lookAgain()
    #expect(link.missing == "Nobody has pressed Start yet.")
    does(scene, .started)
    await link.lookAgain()
    #expect(link.row?.step?.n == 8 && link.found == "That was Sam Rivera." && link.missing == nil)
    #expect(link.ownPage != nil, "the way to Telegram is still there")
    does(scene, .connected)
    await link.lookAgain()
    #expect(link.page == .connected(account: "Sam Rivera", item: "Messages from now on are read."))
    #expect(scene.model.connected.map(\.service) == ["telegram"])
    // Once connected it looks no more by itself.
    let asked = await scene.asked("/reauth").count
    await link.lookAgain()
    #expect(await scene.asked("/reauth").count == asked)
  }

  /// Whoever puts the sheet away has signed nothing, and is at the same step.
  @Test func withoutTheSignatureItGoesNoFurther() async throws {
    let scene = try await ConnectionsScene()
    let flow = try await upToTheSignature(scene)
    await flow.signStep(nil)
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    let checks = await scene.asked("/reauth").count
    let back = try await comesBack(scene, flow)
    #expect(await scene.asked("/reauth").count == checks)
    #expect(back.page == .guide && back.row?.step?.n == 6 && back.ownPage == nil)
    #expect(back.row?.pendingId != nil)
  }

  // MARK: The chats

  @Test func aChatIsForgottenFromTheConnection() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_telegram"))
    let flow = scene.flow(.detail, id: Self.account)
    await flow.readChats()
    #expect(flow.chats.count == 7 && flow.chats.first?.title == "Lee Moss")
    let lee = try #require(flow.chats.first)
    flow.forget(lee)
    #expect(flow.isDone)
    flow.closed()
    try await eventually("what goes is shown") { scene.stage.surface != nil }
    #expect(scene.stage.surface?.surface == MessageAct.purgeSheet)
    #expect(scene.stage.surface?.parameters.values.contains(lee.id) == true)
    // Nothing is deleted before that sheet is signed.
    #expect(await scene.demo.daemon.seen.filter { $0.method == "DELETE" }.isEmpty)
  }

  // MARK: The budget (tg.budget_taps)

  /// The owner's own taps from the list to "Done", one signature included. Five minutes are 300 seconds; with 15 for
  /// each tap that leaves room for reading.
  @Test func theSetUpFitsIntoItsFiveMinutes() async throws {
    let scene = try await ConnectionsScene()
    // The service in the list, and the space.
    var taps = 2
    var flow = scene.flow(.service("telegram"))
    await flow.connect(to: "personal")
    while case .guide = flow.page, taps < 40 {
      let at = try #require(flow.row?.step)
      let step = try #require(flow.service?.guide).steps[at.n - 1]
      switch step.kind {
      // The page or the words, and "Done".
      case .open where flow.ownPage == nil, .copy:
        taps += 2
        await flow.check()
      // The link of this one set-up, and Start in Telegram. The sheet goes on by itself.
      case .open:
        taps += 2
        does(scene, .started)
        await flow.lookAgain()
      case .enter:
        taps += 1
        await flow.enter(["token": "good-key"])
      // "Review" and "Allow".
      case .sign:
        taps += 2
        await flow.signStep(nil)
        flow = try await sign(scene, flow)
      // Settings, Chat Automation, the bot, the chats, and only replying.
      case .check:
        taps += 5
        does(scene, .connected)
        await flow.lookAgain()
      default:
        Issue.record("\(step.kind) stands in the way")
        return
      }
    }
    #expect(flow.page == .connected(account: "Sam Rivera", item: "Messages from now on are read."))
    taps += 1
    #expect(taps <= 20, "\(taps) taps")
    #expect(scene.model.service("telegram")?.minutes == 5)
  }

  // MARK: Pictures

  @Test func theSheets() async throws {
    let scene = try await ConnectionsScene()
    try pictures("service", scene.flow(.service("telegram")))
    let first = scene.flow(.service("telegram"))
    await first.connect(to: "personal")
    try pictures("botfather", first)
    for _ in 0..<3 { await first.check() }
    await first.enter(["token": "another"])
    try pictures("token", first)
    await first.enter(["token": "good-key"])
    try pictures("allow", first)
    await first.signStep(nil)
    let flow = try await sign(scene, first)
    try pictures("start", flow)
    does(scene, .started)
    await flow.lookAgain()
    try pictures("chats-to-choose", flow)
    does(scene, .connected)
    await flow.lookAgain()
    try pictures("connected", flow)
  }

  @Test func theConnection() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_telegram"))
    let flow = scene.flow(.detail, id: Self.account)
    await flow.readChats()
    try pictures("detail", flow)
  }

  private func pictures(_ name: String, _ flow: ConnectionFlow) throws {
    let isPhone = Size.target == Size.touch
    for isLargest in isPhone ? [false, true] : [false] {
      let (width, height): (CGFloat, CGFloat) =
        isPhone ? (isLargest ? 320 : 393, isLargest ? 1500 : 852) : (440, 720)
      for scheme in [ColorScheme.light, .dark] {
        let page = ConnectionSheet(flow: flow).frame(width: width, height: height)
          .background(Tint.canvas)
          .environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
          .environment(\.colorScheme, scheme).environment(\.locale, Locale(identifier: "en_GB"))
          .environment(\.timeZone, .gmt).dynamicTypeSize(isLargest ? .accessibility5 : .large)
        let image = try #require(WindowPicture.take(page, scheme))
        #expect(!CardHarness.isOneColour(image), "\(name)")
        let file =
          "\(isPhone ? "phone" : "mac")-\(isLargest ? "largest" : "usual")-\(scheme == .dark ? "dark" : "light").png"
        Testing.Attachment.record(image, named: "telegram-\(name)-\(file)", as: .png)
        try save(image, page: "telegram-\(name)", file: file)
      }
    }
  }

  private func save(_ image: CGImage, page: String, file: String) throws {
    guard let shelf = LookPicture.Shelf.asked else { return }
    let folder = shelf.folder.appending(path: "screen/XinuFeatures/\(page)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let destination = try #require(
      CGImageDestinationCreateWithURL(
        folder.appending(path: file) as CFURL, UTType.png.identifier as CFString, 1, nil))
    CGImageDestinationAddImage(destination, image, nil)
    try #require(CGImageDestinationFinalize(destination))
  }
}
