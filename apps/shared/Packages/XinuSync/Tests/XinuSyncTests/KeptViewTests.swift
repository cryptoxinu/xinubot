import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// The views that the owner keeps, on each of their devices.
@MainActor @Suite struct KeptViewTests {
  private let id = "vw_01JZ0000000000000000000001"
  private let card = "crd_01JZ0000000000000000000001"

  private func daemon() async -> FakeDaemon {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.add(
      card: CardRecord(
        id: card, threadId: thread, state: .open, createdBy: .bot,
        body: .view(ViewCard(viewId: id, rev: 1))))
    await daemon.show(
      KitView(id: id, rev: 1, title: "Trains", blocks: []), card: card, in: thread)
    return daemon
  }

  private func open(_ daemon: FakeDaemon, _ device: DeviceId = "dev_1") async throws -> Workspace {
    let workspace = try await Device(daemon, id: device).open()
    try await eventually("the list is read") { try await workspace.store.keptViews() != nil }
    return workspace
  }

  private func send(_ workspace: Workspace, _ route: String, _ body: JSONObject = [:])
    async throws
  {
    _ = try await workspace.now(Mutation(kind: .other, route: route, body: body))
  }

  private func names(_ workspace: Workspace) async throws -> [String]? {
    try await workspace.store.keptViews()?.map(\.name)
  }

  @Test func whatOneDeviceKeepsIsOnTheOther() async throws {
    let daemon = await daemon()
    let (one, two) = (try await open(daemon), try await open(daemon, "dev_2"))
    #expect(try await names(one) == [])
    try await send(one, "POST /views/\(id)/keep", ["name": .string("To Bergen")])
    for device in [one, two] {
      try await eventually("kept") { try await names(device) == ["To Bergen"] }
    }
    // A device that comes later never heard of it and reads it.
    let three = try await Device(daemon, id: "dev_3").open()
    try await eventually("read") { try await names(three) == ["To Bergen"] }
    try await send(two, "DELETE /views/\(id)")
    for device in [one, two, three] {
      try await eventually("removed") { try await names(device) == [] }
    }
  }

  /// Words went out of its name. Only the daemon knows what is left of it.
  @Test func aNameThatLostWordsIsReadAgain() async throws {
    let daemon = await daemon()
    let workspace = try await open(daemon)
    try await send(workspace, "POST /views/\(id)/keep", ["name": .string("Trains to 4471")])
    try await eventually("kept") { try await names(workspace) == ["Trains to 4471"] }
    await daemon.reword(kept: id, to: "Trains")
    await daemon.append(
      .purgeApplied(
        XinuProtocol.PurgeApplied(
          n: 1, tombstoneId: "tmb_1", refs: [], seqs: [], reworded: [id],
          proof: Proof(keyId: "k", sig: "s"))), in: nil)
    try await eventually("read again") { try await names(workspace) == ["Trains"] }
  }

  /// One of last month does not know the list, and the rest works as before.
  @Test func anOlderDaemonHasNoList() async throws {
    let daemon = await daemon()
    await daemon.set { $0.keepsViews = false }
    let workspace = try await Device(daemon, id: "dev_1").open()
    try await eventually("live") { workspace.link.isLive }
    await daemon.add(
      message: MessageRecord(
        id: "msg_01JZ0000000000000000000001", threadId: thread, role: .bot, source: .bot,
        blocks: [.text(TextBlock(text: "Hello"))], origin: .agent, createdAt: 1))
    try await eventually("heard") {
      try await workspace.store.thread(thread).messages.count == 1
    }
    #expect(try await workspace.store.keptViews() == nil)
  }
}
