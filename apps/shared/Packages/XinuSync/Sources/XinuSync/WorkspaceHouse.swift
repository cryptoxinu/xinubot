import Foundation
import XinuProtocol
import XinuStore

public enum HouseError: Error, Equatable {
  /// There was no way to the server, so nothing left this device.
  case notSent
  /// It left, and no answer came back. Whether it was done is not known.
  case noWord
  /// The server said no.
  case refused(ErrorCode)
}

/// The routes of the house. Nothing of them waits in the outbox: a lamp that switches minutes later is worse than one
/// that does not switch.
extension Workspace {
  /// How long a tap waits for a connection that is just coming back.
  static let housePatience: Duration = .seconds(3)
  /// After this the server does not do it any more: a request can be held up on a line that has just died, and arrive
  /// when nobody waits for it.
  static let houseEnd: Duration = .seconds(5)

  public func readHouse() async throws -> HouseView {
    try JSONDecoder().decode(HouseView.self, from: await engine.read("/house"))
  }

  public func act(_ part: PartId, _ setting: HouseSetting) async throws -> HouseActAnswer {
    // Two taps in one millisecond have an order too: the server lets the later one win.
    let tapped = max(ContinuousClock.now, lastTap + .milliseconds(1))
    lastTap = tapped
    return try await ask(
      "POST /house/act",
      [
        "part": .string(part), "ability": .string(setting.ability.rawValue),
        "value": setting.value,
      ], times: TapTimes(tapped: tapped, fields: ["tTap": .zero, "until": Self.houseEnd]))
  }

  /// An answer to a card that moves things: "Undo", "Do it". It has the time of a tap on a tile and no more.
  public func atHome(_ mutation: Mutation) async throws {
    _ = try await askData(
      mutation, times: TapTimes(tapped: .now, fields: ["until": Self.houseEnd]))
  }

  /// Asks the device once what it is.
  public func check(_ part: PartId) async throws -> HouseReadAnswer {
    try await ask("POST /house/read", ["part": .string(part)])
  }

  /// Listens for what announces itself. Returns when that ends.
  public func findDevices(in home: DeviceId? = nil) async throws -> Millis {
    let answer: HouseFindAnswer = try await ask(
      "POST /house/find", home.map { ["home": .string($0)] } ?? [:])
    return answer.until
  }

  /// Adds a device and waits until it is told how that ended. The code is in the body of this request and nowhere else.
  /// With the `op` of an earlier call it asks how that one stands.
  public func pair(
    candidate: String?, code: String?, as op: UUID = UUID(), in home: DeviceId? = nil
  ) async throws -> HousePairAnswer {
    var body: JSONObject = ["proof": .object(code.map { ["code": .string($0)] } ?? [:])]
    if let candidate { body["candidate"] = .string(candidate) }
    if let home { body["home"] = .string(home) }
    var isUnderWay = false
    while true {
      let answer: HousePairAnswer
      do {
        answer = try await ask("POST /house/pair", body, as: op)
      } catch HouseError.notSent where isUnderWay {
        // This question did not leave. The adding did.
        throw HouseError.noWord
      }
      guard answer.state == .pairing else { return answer }
      isUnderWay = true
      // The same request again tells how it stands and adds nothing twice.
      try await clock.sleep(for: .seconds(2))
    }
  }

  /// Takes a device, or a bridge with all behind it, out of the house.
  public func removeDevice(_ id: String) async throws -> HouseRemoveAnswer {
    try await ask("DELETE /house/devices/\(id)")
  }

  /// Answers with what else it changed, in the server's words: a name that another thing no longer has.
  public func change(_ part: PartId, _ change: JSONObject) async throws -> String? {
    let answer: JSONValue = try await ask("PATCH /house/parts/\(part)", change)
    guard case .object(let fields) = answer, case .string(let words)? = fields["words"] else {
      return nil
    }
    return words
  }

  /// It is not shown again.
  public func putAway(candidate key: String) async throws {
    let name = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? key
    let _: JSONValue = try await ask("PATCH /house/candidates/\(name)", ["notMine": .bool(true)])
  }

  private func ask<Answer: Decodable>(
    _ route: String, _ body: JSONObject = [:], as op: UUID = UUID(), times: TapTimes? = nil
  ) async throws -> Answer {
    try JSONDecoder().decode(
      Answer.self,
      from: await askData(Mutation(kind: .other, route: route, body: body), as: op, times: times))
  }

  private func askData(
    _ mutation: Mutation, as op: UUID = UUID(), times: TapTimes? = nil
  ) async throws -> Data {
    do {
      return try await engine.now(
        mutation, as: op, patience: Self.housePatience, waits: true, times: times,
        unsent: HouseError.notSent)
    } catch let error as DaemonError {
      throw error.body.map { HouseError.refused($0.code) } ?? HouseError.noWord
    } catch is NoWord {
      throw HouseError.noWord
    }
  }
}
