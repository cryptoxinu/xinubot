import Foundation
import XinuProtocol

/// What a widget, a control, Siri or a shortcut can ask of the house. None of it needs a signature: nothing here
/// unlocks, opens a garage or heats.
public enum OutsideAct: Sendable, Equatable {
  case power(PartId, on: Bool)
  case lock(PartId)
  case scene(HouseGroupId)
}

/// How such an act has ended.
public enum OutsideEnd: Sendable, Equatable {
  /// Every thing in it has said so.
  case done
  /// It was given on, and the thing takes its time, as a lock does.
  case underWay
  /// These did not do it, by their names.
  case silent([String])
  /// Only the owner in the app may do this.
  case needsApp
  /// It is not in the house any more.
  case isGone
  /// Nothing left this device.
  case noWay
  /// It left, and nobody knows what became of it.
  case noWord
  /// With the words of the server, when it has any.
  case refused(String?)
  case unpaired
}

/// What the house is after it, as far as it has said so.
public struct OutsideAnswer: Sendable, Equatable {
  public let end: OutsideEnd
  public let house: HouseView?
}

extension Client {
  /// So long somebody looks at a control that does nothing. What is not on its way by then is not sent any more.
  public static let outsideReach: Duration = .seconds(4)
  /// The server answers after 3 seconds at the latest, and the way takes a moment.
  public static let outsideLimit: Duration = .seconds(9)

  /// The house as it is now, also while the app is locked. Nil: it could not be read.
  public func houseOutside() async -> HouseView? {
    try? await timed(Self.outsideReach) {
      try await self.direct { try await $0.get("/house", as: HouseView.self) }
    }
  }

  /// The house as it was last read, where the store can be opened: not while the phone is locked.
  public func keptHouse() async -> HouseView? {
    try? await borrow(connects: false) { workspace, _ in try await workspace.store.house() }
  }

  /// Does one thing at home, also while the app is locked. It is the request of a tap on a tile. The house is read right
  /// before it: so it is known what the thing is now, and what time the server has, by which a late tap is not done.
  public func atHome(_ act: OutsideAct) async -> OutsideAnswer {
    let way = Way()
    do {
      return try await timed(Self.outsideLimit) {
        try await self.direct { try await Self.act(act, through: $0, way) }
      }
    } catch is Unpaired {
      return OutsideAnswer(end: .unpaired, house: nil)
    } catch {
      return OutsideAnswer(end: Self.end(error, hasLeft: way.hasLeft), house: way.house)
    }
  }

  @MainActor private final class Way {
    var house: HouseView?
    var hasLeft = false
  }

  private static func act(
    _ act: OutsideAct, through daemon: Daemon, _ way: Way
  ) async throws -> OutsideAnswer {
    let begun = ContinuousClock.now
    let house: HouseView = try await daemon.get("/house")
    way.house = house
    guard let asked = Asks(act, in: house) else { return OutsideAnswer(end: .isGone, house: house) }
    guard asked.isAllowed else { return OutsideAnswer(end: .needsApp, house: house) }
    // Somebody who waited for longer has gone on, or tapped again.
    guard ContinuousClock.now - begun < outsideReach else { throw TransportError.hostSilent }
    var body = asked.body
    body["clientOpId"] = .string(UUID().uuidString.lowercased())
    body["tTap"] = .integer(Int64(house.asOf))
    body["until"] = .integer(Int64(house.asOf) + Workspace.houseEnd.milliseconds)
    way.hasLeft = true
    let answer: HouseActAnswer = try await daemon.call("POST", "/house/act", body)
    return OutsideAnswer(
      end: end(answer, in: house), house: house.after(answer, of: asked.settings))
  }

  private static func end(_ answer: HouseActAnswer, in house: HouseView) -> OutsideEnd {
    if answer.outcomes.contains(where: { $0.result == .refused }) {
      return .refused(answer.words ?? answer.outcomes.compactMap(\.words).first)
    }
    let left = answer.outcomes.filter { $0.result != .confirmed && $0.result != .replaced }
    guard !left.isEmpty else { return answer.outcomes.isEmpty ? .noWord : .done }
    let names = left.filter { $0.result != .sent }.map(\.part)
    guard !names.isEmpty else { return .underWay }
    return .silent(house.parts.filter { names.contains($0.id) }.map(\.name))
  }

  private static func end(_ error: any Error, hasLeft: Bool) -> OutsideEnd {
    if case DaemonError.refused(let body) = error {
      return switch body.code {
      case .notFound: .isGone
      case .houseRefused, .needsApproval: .needsApp
      case .houseTooLate: .refused("Not sent: it was too late.")
      default: .refused(nil)
      }
    }
    return hasLeft ? .noWord : .noWay
  }

  private struct Unpaired: Error {}

  /// What is not done in this time is given up. An intent of the system waits for no longer.
  private func timed<Answer: Sendable>(
    _ limit: Duration, _ work: @escaping @MainActor () async throws -> Answer
  ) async throws -> Answer {
    guard isPairedOutside else { throw Unpaired() }
    let mine = Task { try await work() }
    let end = Task {
      try await Task.sleep(for: limit)
      mine.cancel()
    }
    defer { end.cancel() }
    return try await withTaskCancellationHandler {
      try await mine.value
    } onCancel: {
      mine.cancel()
    }
  }
}

/// One act as the server is asked for it, and what it sets on which part.
private struct Asks {
  let body: JSONObject
  let settings: [PartId: [HouseSetting]]
  let isAllowed: Bool

  init?(_ act: OutsideAct, in house: HouseView) {
    let part = { (id: PartId) in house.parts.first { $0.id == id } }
    switch act {
    case .power(let id, let isOn):
      guard let one = part(id) else { return nil }
      let setting = HouseSetting(ability: .power, value: .string(isOn ? "on" : "off"))
      (body, settings) = (setting.asked(of: "part", id), [id: [setting]])
      // A heater goes off without a signature, as it does on its tile.
      isAllowed = one.abilities.contains(.power) && (one.class != .guarded || !isOn)
    case .lock(let id):
      guard let one = part(id) else { return nil }
      let setting = HouseSetting(ability: .lock, value: .string("locked"))
      (body, settings) = (setting.asked(of: "part", id), [id: [setting]])
      isAllowed = one.kind == .lock
    case .scene(let id):
      guard let scene = house.groups.first(where: { $0.id == id && $0.kind == .scene }) else {
        return nil
      }
      body = HouseSetting(ability: .power, value: .string("on")).asked(of: "group", id)
      settings = Dictionary(
        scene.members.map { ($0.part, $0.set ?? []) }, uniquingKeysWith: { $1 })
      isAllowed = !scene.members.contains { part($0.part)?.class == .guarded }
    }
  }
}

extension HouseSetting {
  fileprivate func asked(of what: String, _ id: String) -> JSONObject {
    [what: .string(id), "ability": .string(ability.rawValue), "value": value]
  }
}

extension HouseView {
  /// Only what a thing has confirmed is so.
  fileprivate func after(_ answer: HouseActAnswer, of settings: [PartId: [HouseSetting]]) -> Self {
    var house = self
    let ends = Dictionary(grouping: answer.outcomes, by: \.part)
    for index in house.parts.indices {
      let id = house.parts[index].id
      guard let mine = ends[id], let at = mine.map(\.at).max(),
        mine.allSatisfy({ $0.result == .confirmed })
      else { continue }
      for setting in settings[id] ?? [] where setting.ability != .cover {
        house.parts[index].state.removeAll { $0.ability == setting.ability }
        house.parts[index].state.append(
          HouseState(ability: setting.ability, value: setting.value, at: at, source: .set))
      }
    }
    return house
  }
}

extension Duration {
  fileprivate var milliseconds: Int64 {
    components.seconds * 1000 + components.attoseconds / 1_000_000_000_000_000
  }
}
