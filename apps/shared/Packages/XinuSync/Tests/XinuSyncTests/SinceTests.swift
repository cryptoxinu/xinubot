import Foundation
import Testing
import XinuProtocol
import XinuStore

@testable import XinuSync

/// An app that is newer than the daemon (R-566). The names are made up, since nothing that ships is newer yet.
@MainActor @Suite struct SinceTests {
  let say = "POST /threads/{id}/messages"
  let path = "/threads/thr_1/messages"

  private func spoken(_ additions: [Addition], max: Int = 1) -> Spoken {
    Spoken(max: max, additions: additions)
  }

  @Test func aFieldIsLeftOutForAnOlderDaemonAlone() throws {
    let new = Addition(route: say, at: ["mood"], since: 2)
    let body: JSONObject = ["blocks": .array([]), "mood": .string("calm")]
    #expect(try spoken([new]).fit("POST", path, body) == ["blocks": .array([])])
    #expect(try spoken([new], max: 2).fit("POST", path, body) == body)
    // The same name in another request is another field.
    #expect(try spoken([new]).fit("POST", "/threads", body) == body)
    #expect(try spoken([new]).fit("GET", path, body) == body)
  }

  @Test func theWayGoesThroughListsAndMembers() throws {
    let new = Addition(route: say, at: ["blocks", "[]", "type=image", "caption"], since: 2)
    func block(_ type: String, _ more: JSONObject) -> JSONValue {
      .object(more.merging(["type": .string(type)]) { first, _ in first })
    }
    let caption: JSONObject = ["caption": .string("A")]
    let body: JSONObject = [
      "blocks": .array([block("image", caption), block("table", caption), .null])
    ]
    #expect(
      try spoken([new]).fit("POST", path, body) == [
        "blocks": .array([block("image", [:]), block("table", caption), .null])
      ])
  }

  @Test func aNewValueOrRouteIsNeverSentAsSomethingElse() throws {
    let when = [
      Addition(route: "POST /update/start", at: ["when"], since: 2),
      Addition(route: "POST /update/start", at: ["when"], value: "tonight", since: 2),
      Addition(route: "GET /features", since: 2),
    ]
    let old = spoken(when)
    #expect(try old.fit("POST", "/update/start", ["when": .string("now")]) == [:])
    #expect(throws: DaemonError.tooOld(.daemon)) {
      try old.fit("POST", "/update/start", ["when": .string("tonight")])
    }
    #expect(throws: DaemonError.tooOld(.daemon)) { try old.fit("GET", "/features") }
    #expect(!old.has("GET /features"))
    #expect(old.has("GET /update"))
    #expect(spoken(when, max: 2).has("GET /features"))
  }

  @Test func whatAPathAsksIsLeftOutToo() throws {
    let new = [
      Addition(route: "GET /threads/{id}/events", at: ["kind"], since: 2),
      Addition(route: "GET /tasks", at: ["kind"], since: 2),
    ]
    let events = "/threads/thr_1/events"
    #expect(try spoken(new).fit("GET", "\(events)?limit=5&kind=note") == "\(events)?limit=5")
    #expect(try spoken(new).fit("GET", "\(events)?kind=note") == events)
    #expect(try spoken(new).fit("GET", "\(events)?limit=5") == "\(events)?limit=5")
    #expect(try spoken(new, max: 2).fit("GET", "/tasks?kind=a") == "/tasks?kind=a")
  }

  @Test func wordsWinOverPlacesThatHoldAnything() {
    let new = Addition(route: "POST /threads/all", since: 2)
    #expect(Spoken.route("POST", "/threads/all", [new]) == "POST /threads/all")
    #expect(Spoken.route("GET", "/threads/thr_1/events?a=/b", []) == "GET /threads/{id}/events")
    #expect(Spoken.route("GET", "/nowhere", []) == nil)
    #expect(Spoken.route("GET", "/threads//events", []) == nil)
  }

  /// The daemon took a message without the field, its answer was lost, and before the next try the daemon was updated.
  /// With the field it would be another operation than the one that was done.
  @Test func aRepeatIsTheSameBytesToAnUpdatedDaemon() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.range = ProtocolRange(min: 1, max: 1) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.engine.know([
      Addition(route: "POST /threads/{id}/shine", since: 2),
      Addition(route: "POST /threads/{id}/messages", at: ["mood"], since: 2),
    ])
    await daemon.turn {
      $0.holdsAnswer = "/threads/\(thread)/messages"
      $0.lostRoutes["/messages"] = 1
    }
    let words = try workspace.json([TextBlock(text: "hello")])
    try await workspace.outbox.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages",
        body: ["blocks": words, "mood": .string("calm")], threadId: thread))
    func tries() async -> [Data] {
      await daemon.seen.filter { $0.method == "POST" && $0.path.hasSuffix("/messages") }.map(\.body)
    }
    try await eventually("it was taken") { await daemon.messages.count == 1 }
    await daemon.turn {
      $0.range = ProtocolRange(min: 1, max: 2)
      $0.cut()
    }
    try await eventually("it knows of the update") {
      await workspace.has("POST /threads/{id}/shine")
    }
    let before = await tries().count
    await daemon.letGo()
    try await eventually("nothing waits") { try await workspace.store.outbox().isEmpty }
    let sent = await tries()
    #expect(sent.count > before, "it was said again to the updated one")
    #expect(Set(sent).count == 1)
    #expect(await daemon.messages.count == 1)
    await workspace.close()
  }

  /// Over the whole way: the daemon sees the message without the field, and what cannot be sent holds nothing up.
  @Test func anOlderDaemonTakesWhatItKnows() async throws {
    let daemon = FakeDaemon()
    await daemon.add(thread: plainThread())
    await daemon.turn { $0.range = ProtocolRange(min: 1, max: 1) }
    let workspace = try await Device(daemon, id: "dev_1").open()
    await workspace.engine.know([
      Addition(route: "POST /threads/{id}/shine", since: 2),
      Addition(route: "POST /threads/{id}/messages", at: ["mood"], since: 2),
    ])
    #expect(await !workspace.has("POST /threads/{id}/shine"))
    let new = Mutation(kind: .other, route: "POST /threads/\(thread)/shine")
    await #expect(throws: DaemonError.tooOld(.daemon)) { try await workspace.now(new) }
    try await workspace.outbox.enqueue(new)
    let words = try workspace.json([TextBlock(text: "hello")])
    try await workspace.outbox.enqueue(
      Mutation(
        kind: .message, route: "POST /threads/\(thread)/messages",
        body: ["blocks": words, "mood": .string("calm")], threadId: thread))
    try await eventually("sent") { try await workspace.texts().contains("hello") }
    let seen = await daemon.seen
    #expect(!seen.contains { $0.path.hasSuffix("/shine") })
    let sent = try #require(seen.last { $0.path.hasSuffix("/messages") })
    #expect(!String(decoding: sent.body, as: UTF8.self).contains("mood"))
    let left = try #require(
      try await workspace.store.outbox().first { $0.mutation.route == new.route })
    #expect(left.state == .refused && left.lastError == .daemonTooOld)
    await workspace.close()
  }
}
