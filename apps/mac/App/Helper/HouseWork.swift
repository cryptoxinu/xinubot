import DaemonHost
import Foundation
import HelperCore
import XinuProtocol
import XinuSync

/// What the bot of another Mac may ask of this one (R-683): to be there for the house in which it stands. Everything else is
/// refused here, whatever that bot says that it may do.
struct HouseWork: HelperWork {
  let house: HelperHouse
  /// The switch at this Mac.
  let isOn: @Sendable () -> Bool

  /// By the names under which that bot looks for them (`OPERATIONS` in `daemon/src/nodes/registry.ts`).
  static let operations: [String: HelperMethod] = [
    "house_mark": .nodeHouseMark, "house_start": .nodeHouseStart, "house_stop": .nodeHouseStop,
    "house_say": .nodeHouseSay,
  ]

  var can: NodeNamespace {
    NodeNamespace(
      name: "house", operations: Self.operations.keys.sorted(), switchOn: isOn(),
      permission: .notNeeded)
  }

  func began(_ line: HelperLine) async {
    guard isOn() else { return }
    await house.began { word in
      switch word {
      case .line(let run, let text): line.tell(.nodeHouseSaid, NodeHouseLine(run: run, line: text))
      case .ended(let run): line.tell(.nodeHouseEnded, NodeRun(run: run))
      case .network(let seen): line.tell(.nodeHouseMoved, seen)
      }
    }
  }

  func answer(
    _ method: HelperMethod, _ params: JSONValue
  ) async -> Result<JSONValue, HelperRefusal> {
    do {
      return .success(try await done(method, params))
    } catch let why as HelperFailure {
      return .failure(.init(why.code, why.message))
    } catch { return .failure(.init(.toolFailed, "that did not work")) }
  }

  private func done(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    if method == .nodeCapabilities { return try jsonValue(NodeCapabilities(namespaces: [can])) }
    guard Self.operations.values.contains(method) else {
      throw HelperFailure(.unsupported, "this Mac does not offer that")
    }
    guard isOn() else { throw HelperFailure(.policyBlocked, "it is turned off at that Mac") }
    switch method {
    case .nodeHouseMark: return try jsonValue(house.seen())
    case .nodeHouseStart:
      let asked = try fromJSON(NodeHouseStart.self, params)
      try await house.start(asked.run, in: asked.mark)
    case .nodeHouseStop: try await house.stop()
    default: throw HelperFailure(.invalidArgument, "nobody waits for an answer to that")
    }
    return .object(["ok": .bool(true)])
  }

  func hears(_ method: HelperMethod, _ params: JSONValue) async {
    guard method == .nodeHouseSay, isOn(), let said = try? fromJSON(NodeHouseLine.self, params)
    else { return }
    await house.say(said.run, said.line)
  }

  func network() async -> NetworkSeen { isOn() ? house.seen() : NetworkSeen() }
  func ended() async { await house.ended() }
  func forget() async throws { try await house.forget() }
  func receiveTrust(_ body: Data, host: String) async throws {
    try await house.receiveTrust(body, host: host)
  }
}
