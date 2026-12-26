import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// Taps on a view that waited for a connection. The Mac takes the request, and can say that it started nothing.
@MainActor @Suite struct HeldTapTests {
  let daemon = FakeDaemon()
  let view = KitView(id: "vw_01JZ0000000000000000000001", rev: 1, title: "Trains", blocks: [])

  private func tap(_ action: String) -> Mutation {
    Mutation(
      kind: .other, route: "POST /views/\(view.id)/act",
      body: ["rev": .integer(1), "action": .string(action), "values": .object([:])],
      threadId: thread, cardId: "crd_1")
  }

  @Test(arguments: [false, true])
  func aTapThatTheMacHoldsBackStaysWithItsReason(theNextWaitsToo: Bool) async throws {
    await daemon.add(thread: plainThread())
    await daemon.show(view, card: "crd_1", in: thread)
    await daemon.turn {
      $0.holdsTaps = ViewHeld(why: .atWork)
      $0.tapsBeforeHold = 1
    }
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.pauseSync()
    for action in ["cheaper", "later"] { try await workspace.outbox.enqueue(tap(action)) }
    await workspace.resumeSync()
    try await eventually("both were asked") {
      try await workspace.store.outbox().allSatisfy { $0.state == .refused }
    }
    #expect(await daemon.taps.map(\.action) == ["cheaper"])
    let left = try await workspace.store.outbox()
    #expect(left.map(\.mutation.body["action"]) == [.string("later")])
    #expect(left.first?.lastError?.rawValue == ViewHeld.Why.atWork.rawValue)

    // The next one is taken, and the old reason goes.
    await daemon.turn { $0.holdsTaps = nil }
    try await eventually("live") { workspace.link.isLive }
    if theNextWaitsToo {
      try await workspace.outbox.enqueue(tap("sooner"))
    } else {
      _ = try await workspace.now(tap("sooner"))
    }
    try await eventually("nothing is left") { try await workspace.store.outbox().isEmpty }
    #expect(await daemon.taps.map(\.action) == ["cheaper", "sooner"])
    await workspace.close()
  }
}
