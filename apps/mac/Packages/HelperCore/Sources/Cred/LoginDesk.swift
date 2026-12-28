import Foundation
import XinuProtocol
import XinuVaultBox

/// The namespace `cred`: the stage of one sign-in. It has no store. What the owner wants to keep goes from here into the
/// vault, inside this process.
public final class LoginDesk: NamespaceHandling {
  let stages: LoginStages
  private let state: StateBox
  private let vault: VaultSealer

  public init(state: StateBox, vault: VaultSealer, clock: any HostClock) {
    self.state = state
    self.vault = vault
    stages = LoginStages(clock: clock)
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    let p = params.fields
    let id = p["stageId"]?.text ?? ""
    switch method {
    case .credStageBegin:
      let begin = try fromJSON(StageBeginParams.self, params)
      try maySign(begin.deviceId)
      return .object(["stageId": .string(try stages.begin(begin))])
    case .credStagePut:
      // By hand: `fromJSON` would copy the value once more.
      try stages.put(
        id, LoginField(rawValue: p["field"]?.text ?? ""), Array((p["value"]?.text ?? "").utf8))
      return Self.done
    case .credStageSeal: return .object(["token": .string(try stages.seal(id))])
    case .credReleaseForFill:
      let signed = try fromJSON(OwnerSigned.self, p["authority"] ?? .null)
      return try jsonValue(try stages.release(id, signed, state.now))
    case .credStageKeep: return try jsonValue(try keep(fromJSON(StageKeepParams.self, params)))
    case .credStageDrop:
      stages.drop(id)
      return Self.done
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  /// The daemon that asked for them is gone, and nobody else knows their names.
  public func ended() { stages.dropAll() }

  private static let done = JSONValue.object(["ok": .bool(true)])

  /// Without a key to sign with nobody could have it given out.
  private func maySign(_ device: DeviceId) throws {
    let state = state.now
    let mine = state.keys.filter { $0.value.deviceId == device }.keys
    guard mine.contains(where: { (try? AuthorityVerifier.key($0, state)) != nil }) else {
      throw HelperFailure(.policyBlocked, "this device cannot sign for its owner")
    }
  }

  private func keep(_ p: StageKeepParams) throws -> VaultSealed {
    let stage = try stages.toKeep(p.stageId)
    if let kept = stage.kept {
      guard kept.op == p.op else { throw HelperFailure(.conflict, "it was kept already") }
      return kept.sealed
    }
    let fields = stage.fields.compactMap { field in
      stage.values[field].map { value in
        VaultFieldBytes(
          name: field == .username ? "user" : field.rawValue, secret: field != .username,
          value: value)
      }
    }
    let sealed = try vault.seal(
      login: fields, item: p.item, space: stage.space,
      over: p.known.map {
        VaultKnown(envelope: $0.envelope, hostWrap: $0.hostWrap, newest: $0.newest, named: true)
      }, for: p.ownerPub)
    return try stages.kept(p.stageId, p.op, sealed)
  }
}
