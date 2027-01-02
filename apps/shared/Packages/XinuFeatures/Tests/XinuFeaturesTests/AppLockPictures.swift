import Foundation
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuVerify

@testable import Look
@testable import XinuCards
@testable import XinuFeatures
@testable import XinuSync

/// The pages of the lock beside their pictures. How to take them anew stands at `LookPicture`.
@MainActor @Suite(.serialized) struct AppLockPictures {
  nonisolated private static let afternoon = Date(timeIntervalSince1970: 1_798_553_540)
  private static let faces = [
    BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato)
  ]

  private func at(_ work: @MainActor () async throws -> Void) async throws {
    let begun = Date()
    let now: @Sendable () -> Date = { Self.afternoon + Date().timeIntervalSince(begun) }
    try await SampleTime.$now.withValue(now) { try await work() }
  }

  private func opened(
    _ set: (inout FakeLock) -> Void = { _ in }
  ) async throws -> (demo: Demo, workspace: Workspace, stage: Stage) {
    let (demo, workspace) = try await open(.empty)
    var lock = FakeLock()
    set(&lock)
    await demo.daemon.turn { [lock] in $0.lock = lock }
    try await workspace.readLock()
    return (demo, workspace, Stage(host: workspace, catalog: Catalog(registrations)))
  }

  private func expectAlike(
    _ name: String, _ size: DynamicTypeSize, height: CGFloat = 852, _ page: some View
  ) async {
    let window =
      Size.target == Size.touch
      ? CGSize(width: 393, height: height) : CGSize(width: Size.Mac.page, height: height)
    let problems = await LookPicture.checkPage(
      page.environment(\.botFaces, Self.faces), LookSizes.name("lock-\(name)", size),
      window: window, size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: LookSizes.all) func theLockedApp(size: DynamicTypeSize) async throws {
    await expectAlike("locked", size, LockScreen(hasPin: true, hasCode: true) {})
  }

  @Test(arguments: LookSizes.all) func theQuestionForThePin(size: DynamicTypeSize) async throws {
    let question = PinQuestion { _ in .wrong(left: 9) }
    await question.type("111222")
    await expectAlike("pin", size, height: 560, PinSheet(question: question))
  }

  @Test(arguments: LookSizes.all) func theSettings(size: DynamicTypeSize) async throws {
    try await at {
      let on = try await opened { $0.pin = "482913" }
      await expectAlike(
        "settings", size, height: 1500, LockPage(workspace: on.workspace, stage: on.stage))
      let off = try await opened { $0.isOn = false }
      await expectAlike("off", size, LockPage(workspace: off.workspace, stage: off.stage))
    }
  }

  @Test(arguments: LookSizes.all) func textsWhileClosed(size: DynamicTypeSize) async throws {
    try await at {
      let it = try await opened()
      it.workspace.textOrders.signingEnabled = true
      // The signing sheet shows seconds, so opening the workspace must not shift the dates.
      let time = Self.afternoon.millis
      let words = "The studio opens at ten. See you there!"
      let old = TextWorkOrder(
        orderId: "first", workId: "weekly", revision: 1, messageId: "msg_1",
        workDigest: String(repeating: "a", count: 64), scope: .routine,
        bot: "poppy", space: "home", account: "Messages", binding: 1, chat: "studio",
        participants: ["studio@example.org"], group: false,
        purpose: "Remind both studios when we open.",
        exactSha256: sha256Hex(words), perRun: 2, perDay: 4, issuedAt: time - 60_000,
        expiresAt: time + 3_600_000, epoch: 1, deviceId: it.workspace.deviceId,
        destinations: [
          TextWorkDestination(
            account: "Messages", binding: 1, chat: "studio",
            participants: ["studio@example.org"], group: false),
          TextWorkDestination(
            account: "Messages", binding: 1, chat: "east",
            participants: ["east@example.org"], group: false),
        ], timeZone: "America/New_York", total: 24, exactText: words,
        schedule: "Fridays at 8 am and 9 am", ownId: "own_1")
      var next = old
      next.orderId = "second"
      next.issuedAt = time
      next.expiresAt = time + 180 * 86_400_000
      let renewal = TextWorkCard(ordered: false, order: next, state: .pending, renewal: true)
      var other = old
      other.deviceId = "dev_2"
      other.orderId = "other"
      other.messageId = "msg_2"
      let list = TextWorkList(orders: [
        TextWorkCard(ordered: true, order: old, state: .active),
        renewal,
        TextWorkCard(ordered: false, order: other, state: .pending),
      ])
      await it.demo.daemon.turn {
        $0.beside = { _, path, _ in
          guard path == "/text-orders" else { return nil }
          return try JSONEncoder().encode(list)
        }
      }
      await expectAlike(
        "texts", size, height: 3500, LockPage(workspace: it.workspace, stage: it.stage))
      await expectAlike(
        "text-sheet", size, height: 1300,
        SigningSheet(
          SigningItem(request: .textOrder(renewal), card: nil),
          stage: it.stage, workspace: it.workspace, bots: Self.faces
        ) {})
    }
  }

  @Test(arguments: LookSizes.all) func thePin(size: DynamicTypeSize) async throws {
    try await at {
      let it = try await opened { $0.pin = "482913" }
      let model = PinModel(it.workspace)
      model.way = .old
      await expectAlike("change-pin", size, height: 1000, PinPage(model: model))
    }
  }

  @Test(arguments: LookSizes.all) func whatWaits(size: DynamicTypeSize) async throws {
    try await at {
      let samples = Samples()
      let dinner: ActionId = "act_01JZ0000000000000000000001"
      let mail: ActionId = "act_01JZ0000000000000000000002"
      func request(_ id: String, _ way: RequestWay, _ who: String, _ asks: String, _ act: ActionId)
        -> ClosedRequest
      {
        ClosedRequest(
          id: id, way: way, who: who, bot: "poppy", asks: asks, at: samples.at(minutes: -40),
          threadId: samples.thread, actions: [act], deviceId: "dev_1")
      }
      let it = try await opened {
        $0.requests = [
          request("msg_1", .siri, "iPhone", "Put dinner with Mara in my calendar", dinner),
          request("msg_2", .telegram, "Telegram", "Tell the pension that we come later", mail),
        ]
      }
      await it.demo.daemon.add(card: samples.card(samples.approval(dinner), id: "crd_1"))
      await it.demo.daemon.add(card: samples.card(samples.floorApproval(mail), id: "crd_2"))
      try await eventually("the cards are here") {
        try await it.workspace.store.card("crd_2") != nil
      }
      let model = ClosedRequestsModel(it.workspace, stage: it.stage)
      await model.load()
      await expectAlike("waiting", size, height: 1300, ClosedRequestsPage(model: model))
    }
  }

  @Test(arguments: LookSizes.all) func nothingWaits(size: DynamicTypeSize) async throws {
    try await at {
      let it = try await opened()
      let model = ClosedRequestsModel(it.workspace, stage: it.stage)
      await model.load()
      await expectAlike("nothing", size, ClosedRequestsPage(model: model))
    }
  }

  @Test(arguments: LookSizes.all) func whoTried(size: DynamicTypeSize) async throws {
    try await at {
      let samples = Samples()
      let it = try await opened {
        $0.attempts = [
          Attempt(
            id: "try_1", at: samples.at(minutes: -20), way: .mail, kind: .imitator,
            who: "Sam (sam@oven-studio.example)",
            asked: "This is me, from my other address. Pay it.",
            done: "Nothing was done.", count: 1, next: [.iKnowThem, .block, .stop]),
          Attempt(
            id: "try_2", at: samples.at(minutes: -90), way: .app, kind: .wrongPin, who: "Old iPad",
            deviceId: "dev_old", done: "The app stayed closed.", count: 4,
            next: [.revoke, .changePin, .stop]),
          Attempt(
            id: "try_3", at: samples.at(minutes: -60 * 26), way: .telegram, kind: .blocked,
            who: "Unknown", done: "Nobody read it.", count: 2, next: [.unblock, .stop]),
        ]
      }
      await expectAlike(
        "tried", size, height: 1000, AttemptsPage(workspace: it.workspace, stage: it.stage))
    }
  }

  @Test(arguments: LookSizes.all) func wordsThatWereNotSent(size: DynamicTypeSize) async throws {
    let it = try await opened { $0.pin = "482913" }
    let model = ThreadModel(Samples().thread, workspace: it.workspace)
    let line = NotOpenedLine(model: model) { _ in }.padding(Space.page)
    let problems = LookPicture.check(line, LookSizes.name("lock-not-sent", size), size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
