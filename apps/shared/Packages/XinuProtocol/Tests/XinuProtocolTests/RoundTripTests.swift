import Foundation
import Testing
import XinuProtocol

@Suite("codegen.round_trip")
struct RoundTripTests {
  private func again<T: Codable>(_ type: T.Type, _ value: JSONValue) throws -> JSONValue {
    try json(try decode(type, value))
  }

  @Test("every fixture comes back unchanged")
  func fixtures() throws {
    let fixtures = try protoFile("fixtures/types.json", as: [Fixture].self)
    #expect(Set(fixtures.map(\.type)) == Set(allTypes.keys))
    for fixture in fixtures {
      let type = try #require(allTypes[fixture.type])
      #expect(try again(type, fixture.value) == fixture.value, "\(fixture.type)")
    }
  }

  @Test("what a newer daemon sends is kept and written back as it was")
  func unknown() throws {
    for fixture in try protoFile("fixtures/unknown.json", as: [Fixture].self) {
      let type = try #require(allTypes[fixture.type])
      #expect(try again(type, fixture.value) == fixture.value, "\(fixture.type)")
      switch fixture.type {
      case "EventFrame":
        let frame = try decode(EventFrame.self, fixture.value)
        #expect(frame.payload == .unknown("garden.watered", .object(["litres": .integer(3)])))
        #expect(frame.type == "garden.watered")
      case "CardRecord":
        let card = try decode(CardRecord.self, fixture.value)
        guard case .unknown("garden", _) = card.body else {
          Issue.record("the card is not unknown")
          continue
        }
      case "MessageBlock":
        guard case .unknown("drawing", _) = try decode(MessageBlock.self, fixture.value) else {
          Issue.record("the block is not unknown")
          continue
        }
      case "DeviceRecord":
        #expect(try decode(DeviceRecord.self, fixture.value).kind == .unknown("toaster"))
      default: Issue.record("no check for \(fixture.type)")
      }
    }
  }

  @Test("an epoch in seconds stays the whole number it is")
  func epoch() throws {
    let body = OwnerResume(
      expiresAt: 1_800_000_600, epoch: 1_800_000_000, deviceId: "dev", nonce: "nonce")
    let text = String(decoding: try JSONEncoder().encode(body), as: UTF8.self)
    #expect(text.contains("\"epoch\":1800000000"))
    #expect(try decode(OwnerResume.self, json(body)).epoch == 1_800_000_000)
  }

  @Test("deep nesting is refused")
  func depth() {
    let text = String(repeating: "[", count: 100_000) + String(repeating: "]", count: 100_000)
    #expect(throws: (any Error).self) {
      try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }
    let deep = String(repeating: "[", count: 66) + String(repeating: "]", count: 66)
    #expect(throws: (any Error).self) {
      try JSONDecoder().decode(JSONValue.self, from: Data(deep.utf8))
    }
  }

  @Test("the list of routes holds what the clients need")
  func routes() throws {
    let snapshot = try #require(Route.all.first { $0.path == "/snapshot" })
    #expect(snapshot.method == "GET" && snapshot.auth == .device && !snapshot.mutation)
  }
}
