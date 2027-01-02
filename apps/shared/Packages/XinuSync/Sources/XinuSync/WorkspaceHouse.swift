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

  /// The owner opens one thing, or lets it heat (R-477). The face is asked at the tap, with the words of the button, and what
  /// is signed is good for this act alone and for half a minute. `card`: the one that asks for it, which then says what came of
  /// it. `onSigned`: from now on it is on its way.
  @discardableResult
  public func open(
    _ part: PartId, named name: String, _ setting: HouseSetting, reason: String,
    card: CardId? = nil, onSigned: @MainActor () -> Void = {}
  ) async throws -> HouseActAnswer {
    let tapped = ContinuousClock.now
    // The time of the server, for it counts the half minute.
    guard link.isLive, let at = await engine.lookTime() else { throw HouseError.notSent }
    let signed = try await sign(
      .houseAct(
        OwnerHouseAct(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: part, name: name,
          ability: setting.ability.rawValue, value: setting.value, at: at)), reason: reason)
    onSigned()
    var body: JSONObject = ["authority": try json(signed)]
    if let card { body["card"] = .string(card) }
    return try await ask(
      "POST /house/act/signed", body, times: TapTimes(tapped: tapped, fields: ["tTap": .zero]))
  }

  /// The owner says that the network the server stands in is their home (R-464). The face is asked at the tap, and the server
  /// refuses it when it stands in another one by then.
  public func isHome(_ network: HouseNetwork, reason: String) async throws {
    guard link.isLive else { throw HouseError.notSent }
    let signed = try await sign(
      .houseNetwork(
        OwnerHouseNetwork(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", mark: network.mark, at: network.since,
          passing: network.passing)), reason: reason)
    let _: JSONValue = try await ask("POST /house/network", ["authority": try json(signed)])
  }
  /// They are not asked about it again.
  public func isNoHome(_ network: HouseNetwork) async throws {
    let _: JSONValue = try await ask("POST /house/network/no", ["mark": .string(network.mark)])
  }

  public func forgetHome(_ mark: String) async throws {
    let _: JSONValue = try await ask(
      "POST /house/network/no", ["mark": .string(mark), "forget": .bool(true)])
  }

  /// An answer to a card that moves things: "Undo", "Do it". It has the time of a tap on a tile and no more.
  public func atHome(_ mutation: Mutation) async throws {
    let times = TapTimes(tapped: .now, fields: ["until": Self.houseEnd])
    let op = UUID()
    if let proved = await provingHouse(mutation, op) {
      do {
        _ = try await askData(proved, as: op, times: times)
        return
      } catch HouseError.refused(let code) where code == .needsApproval || code == .badSignature {
        // The server knows this opening no more. The choice counts without it, and what opens a way in is signed then.
      }
    }
    _ = try await askData(mutation, times: times)
  }
  /// "In which house?" says which door is meant, so the open app proves the choice, over the card and the whole answer.
  /// Nil: it is another button, or the app is closed.
  private func provingHouse(_ item: Mutation, _ op: UUID) async -> Mutation? {
    guard let card = item.cardId, item.route == "POST /cards/\(card)/answer",
      let answer = item.body["answer"], case .object(let fields) = answer,
      fields["action"] == JSONValue.string("house")
    else { return nil }
    let session = await proof(of: op, in: card, answer, by: .app)
    guard !session.isEmpty else { return nil }
    return Mutation(
      kind: item.kind, route: item.route, body: item.body.merging(session) { $1 },
      expiresAt: item.expiresAt, threadId: item.threadId, cardId: card)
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

  // MARK: A look at a camera

  public func lookTime() async -> Millis? { await engine.lookTime() }

  /// Asks for one look, for a tap of this moment. `id` is good for one: the pieces of the look carry it.
  public func look(
    _ part: PartId, rev: Int, view: String, id: String
  ) async throws -> HouseLookAnswer {
    guard let screen = house.lookScreen else { throw HouseError.notSent }
    return try await look(part, rev: rev, view: view, id: id, screen: screen)
  }

  public func look(
    _ part: PartId, rev: Int, view: String, id: String, screen: String
  ) async throws -> HouseLookAnswer {
    guard screen == house.lookScreen else { throw HouseError.notSent }
    let body: JSONObject = [
      "requestId": .string(id), "part": .string(part), "partRev": .integer(Int64(rev)),
      "view": .string(view), "lookScreen": .string(screen),
    ]
    return try JSONDecoder().decode(
      HouseLookAnswer.self, from: await once("POST /house/look", body, tapped: .now))
  }

  /// The view is still open. Without this word every few seconds the server ends the look.
  public func keepLooking(_ id: String) async throws {
    _ = try await once("POST /house/look/\(id)/open")
  }

  /// When this does not arrive the look ends by itself a moment later.
  public func endLook(_ id: String) async {
    _ = try? await once("DELETE /house/look/\(id)")
  }

  private func once(
    _ route: String, _ body: JSONObject? = nil, tapped: ContinuousClock.Instant? = nil
  ) async throws -> Data {
    do {
      return try await engine.once(route, body, tapped: tapped)
    } catch let error as DaemonError {
      throw error.body.map { HouseError.refused($0.code) } ?? HouseError.noWord
    } catch TransportError.hostSilent {
      throw HouseError.notSent
    } catch is TransportError {
      throw HouseError.noWord
    }
  }

  /// It is not shown again.
  public func putAway(candidate key: String) async throws {
    let name = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? key
    let _: JSONValue = try await ask("PATCH /house/candidates/\(name)", ["notMine": .bool(true)])
  }

  func ask<Answer: Decodable>(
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
