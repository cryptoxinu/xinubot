import Foundation
import XinuProtocol
import XinuStore

/// What the owner does on the pages about the Mac. All of it needs a live link, and none of it is ever queued: a tap
/// that nobody answered did nothing.
extension Workspace {
  /// Nothing starts any more until "Resume", which is signed. The daemon's own word that it stands still comes with
  /// the stream.
  public func pause() async throws { try await now(Mutation(kind: .other, route: "POST /pause")) }

  /// Hands a key or a password to the Mac. It is in no store, no log and no error on this device.
  /// False: the Mac keeps it aside, and nothing uses it until the owner has said elsewhere that this device is theirs.
  @discardableResult
  public func keep(secret value: String, as name: SecretName) async throws -> Bool {
    let answer = try await now(
      Mutation(
        kind: .other, route: "POST /secrets/\(name.text)", body: ["value": .string(value)]))
    guard case .object(let said) = answer else { return true }
    return said["waits"] != .bool(true)
  }

  /// Puts a change of the rules down. It holds only once it is signed.
  public func stage(_ items: [JSONValue]) async throws -> PolicyPendingAnswer {
    let answer = try await now(
      Mutation(kind: .other, route: "POST /policy/pending", body: ["items": .array(items)]))
    guard let staged: PolicyPendingAnswer = Lenient.decode(answer) else {
      throw DaemonError.unreadable
    }
    return staged
  }

  /// Holds at once and needs no face: what is at work in the folder loses it.
  public func close(folder id: FolderId) async throws {
    try await now(Mutation(kind: .other, route: "POST /folders/\(id)/close"))
  }

  /// Bots ask first again. It needs no face either.
  public func revoke(grant id: String) async throws {
    try await now(Mutation(kind: .other, route: "POST /grants/\(id)/revoke"))
  }

  public func tell(credit micro: Int, at provider: String) async throws {
    try await price([
      "kind": .string("credit"), "provider": .string(provider),
      "loadedMicro": .integer(Int64(micro)),
    ])
  }

  /// What a million tokens cost, in and out.
  public func tell(price input: Int, _ output: Int, of model: Prices.Missing) async throws {
    try await price([
      "kind": .string("price"), "provider": .string(model.provider), "model": .string(model.model),
      "input": .integer(Int64(input)), "output": .integer(Int64(output)),
    ])
  }

  private func price(_ entry: JSONObject) async throws {
    try await now(Mutation(kind: .other, route: "POST /prices", body: ["entry": .object(entry)]))
  }

  /// The better model for writing answers this talk too, or the usual one again.
  public func use(stronger: Bool, in thread: ThreadId) async throws -> ModelSwitch {
    let answer = try await now(
      Mutation(
        kind: .other, route: "PUT /threads/\(thread)/model",
        body: ["choice": stronger ? .string("writing") : .null]))
    guard let change: ModelSwitch = Lenient.decode(answer) else { throw DaemonError.unreadable }
    return change
  }

  /// Ends the trust in a device that the owner does not know.
  public func remove(device id: DeviceId) async throws {
    try await now(Mutation(kind: .other, route: "POST /devices/\(id)/revoke"))
    try know(id)
  }

  /// Stops what a device began that was removed. Until then it goes on and asks (R-578).
  public func stopWork(of id: DeviceId) async throws {
    try await now(Mutation(kind: .other, route: "POST /devices/\(id)/stop"))
  }

  /// This device ends here. `about` is what the owner says of those that they are still asked about.
  func leave(about: [WhoseDevice]) async throws {
    let said: [JSONValue] = about.map {
      .object(["deviceId": .string($0.deviceId), "is": .string($0.is.rawValue)])
    }
    try await now(
      Mutation(
        kind: .other, route: "POST /devices/\(deviceId)/revoke",
        body: said.isEmpty ? [:] : ["about": .array(said)]))
  }

  /// The devices that came since this one looked last and that the owner said nothing about yet.
  func checkDevices() async {
    guard let answer: DeviceList = try? await load("/devices") else { return }
    let there = answer.devices.filter { $0.state == .enrolled && $0.id != deviceId }
    do {
      guard let known = try knownDevices else {
        // The first look: whoever is there was there before this device.
        return try remember(there.map(\.id))
      }
      arrived = there.filter { !known.contains($0.id) }
      for device in arrived where hasAnswered(device.id) { try know(device.id) }
    } catch {
      // It looks again at the next connection.
    }
  }

  /// When a new device came. Nil when this one only found it in the list.
  public func arrival(of device: DeviceId) -> Date? { arrivals[device].map(Date.init(millis:)) }

  /// "It was me", or it is gone.
  public func know(_ id: DeviceId) throws {
    try remember((knownDevices ?? []) + [id])
    arrived.removeAll { $0.id == id }
  }
}

/// A device that the owner is still asked about.
public struct OpenDevice: Identifiable, Hashable, Sendable {
  public let id: DeviceId
  public let name: String
}

extension ErrorBody {
  /// Those that nobody could answer for once this device is gone. Empty for every other refusal.
  var whoseFirst: [OpenDevice] {
    guard code == .conflict, details?["reason"] == .string("whose_first"),
      case .array(let devices)? = details?["devices"]
    else { return [] }
    return devices.compactMap {
      guard case .object(let it) = $0, case .string(let id)? = it["id"],
        case .string(let name)? = it["name"]
      else { return nil }
      return OpenDevice(id: id, name: name)
    }
  }
}

/// The only names that this app gives a secret. A lane that brings another kind of secret adds its case here.
public enum SecretName: Hashable, Sendable {
  case provider(Slug)

  public var text: String {
    switch self {
    case .provider(let slug): "provider.\(slug)"
    }
  }
}

/// What the other model means for this talk: so much more for each day, or less, as far as the last days tell.
public struct ModelSwitch: Decodable, Sendable, Equatable {
  public let extraDayMicro: Int
}

struct DeviceList: Decodable, Sendable { let devices: [DeviceRecord] }

extension Workspace {
  /// Puts words into the composer of a talk, for the owner to finish and send. What stands there already stays.
  public func offer(_ words: String, in thread: ThreadId) async {
    guard let composer = try? await store.composer(thread), composer.text.text.isEmpty,
      composer.text.attachments.isEmpty
    else { return }
    await ownerState.type(UnsentText(text: words, ranges: [], attachments: []), in: thread)
  }
}
