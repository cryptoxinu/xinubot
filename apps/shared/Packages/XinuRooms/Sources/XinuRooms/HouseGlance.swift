import Foundation
import Look
import XinuProtocol

/// One thing of the house as it is shown outside the app, on a widget or a control. Its words are those of its tile.
public struct GlancePart: Sendable, Equatable {
  /// What can be asked of it out there.
  public enum Act: Sendable { case switches, locks, none }
  public typealias Look = KindDisc.Look
  public let id: PartId
  public let name: String
  public let symbol: String
  public let line: String
  public let look: Look
  public let isOn: Bool
  public let act: Act
}

public enum HouseGlance {
  /// First those that the owner uses most, then the others in the order of the rooms. What is to be left alone comes
  /// last: a finger that slips on a widget must not switch it.
  @MainActor
  public static func parts(of house: HouseView, time: HouseTime = HouseTime(now: .now))
    -> [GlancePart]
  {
    let rooms = Dictionary(
      house.rooms.map { ($0.id, ($0.order, $0.name)) }, uniquingKeysWith: { $1 })
    let place = { (part: HousePart) in part.room.flatMap { rooms[$0] } ?? (.max, "") }
    let all = house.parts.sorted {
      (place($0).0, place($0).1, $0.order, $0.name) < (place($1).0, place($1).1, $1.order, $1.name)
    }
    let often = (house.often ?? []).compactMap { id in all.first { $0.id == id && !$0.leaveAlone } }
    let rest = all.filter { one in !often.contains { $0.id == one.id } }
    let can = { (part: HousePart) in act(of: part) != .none && !part.leaveAlone }
    return (often + rest.filter(can) + rest.filter { !can($0) }).map { glance($0, time) }
  }

  public static func scenes(of house: HouseView) -> [HouseGroup] {
    house.groups.filter { $0.kind == .scene }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private static func glance(_ part: HousePart, _ time: HouseTime) -> GlancePart {
    let look = TileLook(part, room: nil, doing: nil, note: nil, time: time)
    // Somebody could go to bed on an old word of a door. So a widget has none.
    let isDoor = part.isWatched
    return GlancePart(
      id: part.id, name: part.name,
      symbol: isDoor ? HouseIcon.symbol(kind: part.kind, icon: part.icon) : look.symbol,
      line: isDoor ? "Look in Rooms" : look.line, look: isDoor ? .off : look.look,
      isOn: !isDoor && part.isPowered == true, act: act(of: part))
  }

  private static func act(of part: HousePart) -> GlancePart.Act {
    if part.kind == .lock, part.abilities.contains(.lock) { return .locks }
    return part.moves(.power) && !part.isGuarded && part.limits.unsaid != true ? .switches : .none
  }
}
