import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// A Mac and a phone of one owner on one daemon.
@MainActor protocol TwoClients {
  var daemon: FakeDaemon { get }
}

@MainActor struct Side {
  let device: Device
  let workspace: Workspace
  var store: Store { workspace.store }
}

extension TwoClients {
  func side(_ id: DeviceId) async throws -> Side {
    let device = try await Device(daemon, id: id)
    return Side(device: device, workspace: try await device.open())
  }

  func both(_ card: CardRecord) async throws -> (mac: Side, phone: Side) {
    await daemon.add(thread: plainThread())
    await daemon.add(card: card)
    let (mac, phone) = (try await side("dev_1"), try await side("dev_2"))
    for one in [mac, phone] {
      try await eventually("the card is here") { try await one.store.card(card.id) != nil }
    }
    return (mac, phone)
  }

  func card(
    _ body: CardRecord.Body, by creator: CardFields.CreatedBy = .bot
  ) -> CardRecord {
    CardRecord(id: "crd_1", threadId: thread, state: .open, createdBy: creator, body: body)
  }

  var question: CardRecord {
    card(
      .question(QuestionCard(prompt: "Which day?", options: ["Mon", "Tue"], allowFreeText: false)))
  }

  func answer(_ side: Side, _ fields: JSONObject) async throws {
    try await side.workspace.outbox.enqueue(
      Mutation(
        kind: .answer, route: "POST /cards/crd_1/answer", body: ["answer": .object(fields)],
        threadId: thread, cardId: "crd_1"))
  }
}
