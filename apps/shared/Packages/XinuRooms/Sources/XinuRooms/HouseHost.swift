import Foundation
import XinuProtocol
import XinuStore
import XinuSync

/// What Rooms needs of the app: the server's own word of the house, and a way to ask for something.
@MainActor
public protocol HouseHost: AnyObject, Sendable {
  var link: LinkState { get }
  var houseNews: AsyncStream<HouseNews> { get }
  func readHouse() async throws -> HouseView
  /// The house as it was last read, from before this start.
  func keptHouse() async -> HouseView?
  func keep(_ house: HouseView) async
  func act(_ part: PartId, _ setting: HouseSetting) async throws -> HouseActAnswer
  /// The owner can sign on this device now.
  var canApprove: Bool { get }
  /// Asks for the face and signs this one act. It throws `WorkspaceError` when nothing was signed.
  func open(
    _ part: PartId, named name: String, _ setting: HouseSetting, reason: String, card: CardId?,
    onSigned: @MainActor () -> Void
  ) async throws -> HouseActAnswer
  /// Asks for the face, and signs that this network is the owner's home. It throws `WorkspaceError` when nothing was signed.
  func isHome(_ network: HouseNetwork, reason: String) async throws
  func isNoHome(_ network: HouseNetwork) async throws
  func forgetHome(_ mark: String) async throws
  func check(_ part: PartId) async throws -> HouseReadAnswer
  func change(_ part: PartId, _ change: JSONObject) async throws -> String?
  func act(group: HouseGroupId, _ setting: HouseSetting) async throws -> HouseActAnswer
  /// `home`: of a house elsewhere, and nil for that of the server.
  func saveScene(_ name: String, in home: DeviceId?) async throws -> HouseSceneAnswer
  func change(room: RoomId, _ change: JSONObject) async throws -> String?
  func change(group: HouseGroupId, _ change: JSONObject) async throws -> String?
  func remove(group: HouseGroupId) async throws
  /// `home`: in a house elsewhere, and nil in that of the server.
  func findDevices(in home: DeviceId?) async throws -> Millis
  /// The same `op` is the same adding, however often it is asked for.
  func pair(
    candidate: String?, code: String?, as op: UUID, in home: DeviceId?
  ) async throws -> HousePairAnswer
  func putAway(candidate key: String) async throws
  func removeDevice(_ id: String) async throws -> HouseRemoveAnswer
  /// The foreground session at the tap, before the request can wait.
  var lookScreen: String? { get }
  /// What the look with this id shows. Listened to before the look is asked for.
  func frames(
    of look: String, onEnd: @escaping @MainActor (HouseFrame.Over?) -> Void
  ) -> AsyncStream<HouseFrame>
  func look(
    _ part: PartId, rev: Int, view: String, id: String, screen: String
  ) async throws -> HouseLookAnswer
  func lookTime() async -> Millis?
  func keepLooking(_ id: String) async throws
  func endLook(_ id: String) async
}

extension Workspace: HouseHost {
  public var houseNews: AsyncStream<HouseNews> { house.news }
  public var lookScreen: String? { house.lookScreen }
  public func frames(
    of look: String, onEnd: @escaping @MainActor (HouseFrame.Over?) -> Void
  ) -> AsyncStream<HouseFrame> {
    house.frames(of: look, onEnd: onEnd)
  }
  public func keptHouse() async -> HouseView? { try? await store.house() }
  /// When it cannot be kept, the next start begins without tiles, and nothing else is lost.
  public func keep(_ house: HouseView) async { try? await store.keepHouse(house) }
}
