import Foundation
import XinuProtocol

/// Rooms, groups and scenes. As with every route of the house, nothing of them waits in the outbox.
extension Workspace {
  /// Sets a scene, or puts everything in a group that can take it to one value. A scene has its own values, so what
  /// stands here for one is not read.
  public func act(group: HouseGroupId, _ setting: HouseSetting) async throws -> HouseActAnswer {
    try await ask(
      "POST /house/act",
      [
        "group": .string(group), "ability": .string(setting.ability.rawValue),
        "value": setting.value,
      ], times: TapTimes(tapped: .now, fields: ["tTap": .zero, "until": Self.houseEnd]))
  }

  /// Saves the lights, plugs and blinds of one house as they are now. A scene with this name is made anew there.
  /// `home`: of that house elsewhere, and nil for the one of the server.
  public func saveScene(
    _ name: String, in home: DeviceId? = nil
  ) async throws -> HouseSceneAnswer {
    var body: JSONObject = ["name": .string(name)]
    if let home { body["home"] = .string(home) }
    return try await ask("POST /house/scenes", body)
  }

  /// Both answer with what else that changed, in the server's words.
  public func change(room: RoomId, _ change: JSONObject) async throws -> String? {
    try await patch("rooms/\(room)", change)
  }
  public func change(group: HouseGroupId, _ change: JSONObject) async throws -> String? {
    try await patch("groups/\(group)", change)
  }

  /// Forgets a scene or a group. What is in it stays in the house.
  public func remove(group: HouseGroupId) async throws {
    let _: JSONValue = try await ask("DELETE /house/groups/\(group)")
  }

  private func patch(_ path: String, _ change: JSONObject) async throws -> String? {
    let answer: JSONValue = try await ask("PATCH /house/\(path)", change)
    guard case .object(let fields) = answer, case .string(let words)? = fields["words"] else {
      return nil
    }
    return words
  }
}
