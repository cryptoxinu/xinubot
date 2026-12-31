import Foundation
import Look
import Observation
import XinuProtocol
import XinuSync

/// The rooms, groups and scenes of the house, and what the owner changes in them. What there is stands in the house as
/// it was read. Here is only what is under way and what came of it.
@MainActor @Observable
public final class Arranging {
  private unowned let rooms: RoomsModel
  /// Whether the page with all of them is open.
  public var isOpen = false
  /// The scenes and groups that are being set.
  private(set) var running: Set<HouseGroupId> = []
  /// What came of the last scene, for the page of the rooms.
  private(set) var said: String?
  /// What came of the last change, for the page with all of them.
  private(set) var words: String?
  private(set) var isBusy = false

  init(_ rooms: RoomsModel) { self.rooms = rooms }

  // MARK: What there is

  private var groupsOfHouse: [HouseGroup] {
    (rooms.view?.groups ?? []).sorted {
      $0.name.localizedStandardCompare($1.name) == .orderedAscending
    }
  }
  var scenes: [HouseGroup] { groupsOfHouse.filter { $0.kind == .scene } }
  var groups: [HouseGroup] { groupsOfHouse.filter { $0.kind == .group } }

  /// The things of a scene or a group that are still in the house, in its own order.
  func parts(of group: HouseGroup) -> [HousePart] {
    group.members.compactMap { rooms.part($0.part) }
  }

  /// What can still be taken in. A scene takes only what it can put back as it is now.
  func others(for group: HouseGroup) -> [HousePart] {
    let has = Set(group.members.map(\.part))
    let all = rooms.rooms.flatMap(\.parts).filter { !has.contains($0.id) }
    return group.kind == .scene ? all.filter { !$0.asItIs.isEmpty } : all
  }

  /// "3 things: Big lamp, Desk lamp and Blind". Each house may have an "Evening", so one of a house elsewhere says so.
  func line(of group: HouseGroup) -> String {
    let parts = parts(of: group)
    let names = parts.map(\.name)
    guard let first = parts.first else { return "Nothing in it is in Rooms any more" }
    let shown = names.count > 3 ? Array(names.prefix(2)) + ["\(names.count - 2) more"] : names
    let house = parts.allSatisfy { $0.home == first.home } ? rooms.houseName(first.home) : nil
    let place = house.map { " in “\($0)”" } ?? ""
    return "\(RoomsModel.things(names.count))\(place): \(HouseWords.list(shown))"
  }

  /// Whether a group has something that goes on and off, and may do so without a signature.
  func canSwitch(_ group: HouseGroup) -> Bool {
    parts(of: group).contains { !$0.isGuarded && $0.moves(.power) }
  }

  // MARK: Setting them

  /// Sets a scene.
  func run(_ scene: HouseGroup) {
    set(scene, HouseSetting(ability: .power, value: .string("on")), done: "\(scene.name) is set.")
  }
  /// Switches everything in a group.
  func turn(_ group: HouseGroup, on isOn: Bool) {
    let word = isOn ? "on" : "off"
    set(
      group, HouseSetting(ability: .power, value: .string(word)),
      done: "\(group.name): all \(word).")
  }

  private func set(_ group: HouseGroup, _ setting: HouseSetting, done: String) {
    guard running.insert(group.id).inserted else { return }
    (said, words) = (nil, nil)
    Task {
      let end: String
      do {
        let answer = try await rooms.host.act(group: group.id, setting)
        end = self.end(answer, done: done)
      } catch { end = Self.words(error) }
      running.remove(group.id)
      (said, words) = (end, end)
    }
  }

  /// A thing that did not do it is named. "Set" is said only when every one of them has said so.
  private func end(_ answer: HouseActAnswer, done: String) -> String {
    if let words = answer.words { return words }
    let left = answer.outcomes.filter { $0.result != .confirmed && $0.result != .replaced }
    guard !left.isEmpty else {
      return answer.outcomes.isEmpty ? "Not known whether it was done." : done
    }
    if let words = left.compactMap(\.words).first, left.count == 1 { return words }
    let moving = left.filter { $0.result == .sent }
    if moving.count == left.count { return "On its way." }
    var silent: [String] = []
    for one in left where one.result != .sent {
      // A lamp of a scene has an outcome for each of its values.
      guard let name = rooms.part(one.part)?.name, !silent.contains(name) else { continue }
      silent.append(name)
    }
    return silent.isEmpty
      ? "Not all of it was done." : "\(HouseWords.list(silent)) did not do it."
  }

  func forget() { said = nil }

  // MARK: Changing them

  /// Saves how it is now in one house as a scene. `home`: in a house elsewhere, and nil in that of the server.
  func save(_ given: String, in home: DeviceId? = nil) async -> Bool {
    let name = Self.bare(given)
    guard !name.isEmpty else { return false }
    let isTaken = isTaken(name, in: home)
    let place = rooms.houseName(home).map { "in “\($0)”" } ?? "at home"
    return await change { [rooms] in
      do {
        return try await rooms.host.saveScene(name, in: home).words
      } catch HouseError.refused(.conflict) {
        throw Refusal(
          words: isTaken
            ? "Something else \(place) is called “\(name)”. Take another name."
            : "There is nothing to save: no light, plug or blind says how it is now.")
      }
    }
  }

  /// Whether a room, a thing or a group of this house has this name. A scene that has it is made anew.
  private func isTaken(_ name: String, in home: DeviceId?) -> Bool {
    let same = { (other: String) in other.compare(name, options: .caseInsensitive) == .orderedSame }
    let there = rooms.rooms(in: home)
    let isGroup = groups.contains { group in
      let has = parts(of: group)
      return same(group.name) && (has.isEmpty || has.contains { $0.home == home })
    }
    return isGroup || there.contains { same($0.name) }
      || there.flatMap(\.parts).contains { same($0.name) }
  }

  func rename(_ group: HouseGroup, to given: String) async -> Bool {
    let name = Self.bare(given)
    guard !name.isEmpty, name != group.name else { return false }
    return await change { [rooms] in
      try await rooms.host.change(group: group.id, ["name": .string(name)])
    }
  }
  func rename(_ room: RoomsModel.Room, to given: String) async -> Bool {
    let name = Self.bare(given)
    guard !name.isEmpty, name != room.name else { return false }
    return await change { [rooms] in
      try await rooms.host.change(room: room.id, ["name": .string(name)])
    }
  }

  /// Takes one thing out. The last one stays: a scene of nothing is none.
  func take(_ part: PartId, outOf group: HouseGroup) async {
    let left = group.members.filter { $0.part != part }
    guard !left.isEmpty else { return }
    await put(left, in: group)
  }
  /// Takes one in, in a scene as it is now.
  func take(_ part: HousePart, into group: HouseGroup) async {
    let set = group.kind == .scene ? part.asItIs : nil
    await put(group.members + [HouseMember(part: part.id, set: set)], in: group)
  }
  private func put(_ members: [HouseMember], in group: HouseGroup) async {
    // What has left the house since would make the server refuse all of it.
    let there = members.filter { rooms.part($0.part) != nil }
    _ = await change { [rooms] in
      try await rooms.host.change(group: group.id, ["members": .array(there.map(\.json))])
    }
  }

  /// Forgets a scene or a group. Its things stay as they are.
  func remove(_ group: HouseGroup) async {
    let isDone = await change { [rooms] in
      try await rooms.host.remove(group: group.id)
      return nil
    }
    if isDone { words = "\(group.name) is removed." }
  }

  func canMove(_ room: RoomsModel.Room, by step: Int) -> Bool { place(of: room, by: step) != nil }
  private var own: [RoomsModel.Room] { rooms.rooms.filter { !$0.id.isEmpty } }
  private func place(of room: RoomsModel.Room, by step: Int) -> (from: Int, to: Int)? {
    guard let from = own.firstIndex(where: { $0.id == room.id }) else { return nil }
    return own.indices.contains(from + step) ? (from, from + step) : nil
  }

  /// Puts a room one place further up or down. Rooms may share a place, so each one that is not at its own gets it.
  func move(_ room: RoomsModel.Room, by step: Int) async {
    guard let (from, to) = place(of: room, by: step) else { return }
    var ids = own.map(\.id)
    ids.swapAt(from, to)
    let before = Dictionary(
      (rooms.view?.rooms ?? []).map { ($0.id, $0.order) }, uniquingKeysWith: { first, _ in first })
    let moved = ids.enumerated().filter { before[$0.element] != $0.offset }
    _ = await change { [rooms] in
      for (order, id) in moved {
        _ = try await rooms.host.change(room: id, ["order": .integer(Int64(order))])
      }
      return nil
    }
  }

  private struct Refusal: Error { let words: String }

  /// One at a time. The house is read again also when it failed: a part of it may have been done.
  private func change(_ work: @escaping () async throws -> String?) async -> Bool {
    guard !isBusy else { return false }
    (isBusy, words) = (true, nil)
    defer { isBusy = false }
    do {
      let also = try await work()
      await rooms.readAgain()
      words = also
      return true
    } catch {
      await rooms.readAgain()
      words = (error as? Refusal)?.words ?? Self.words(error)
      return false
    }
  }

  private static func words(_ error: any Error) -> String {
    switch error as? HouseError {
    case .refused(.conflict): "Something else at home has this name. Take another one."
    case .refused(.notFound), .refused(.invalidArgument): "It has changed meanwhile. Look again."
    case .refused(.houseTooLate): HouseWords.tooLate
    case .noWord: "Not known whether it was done."
    default: AddingModel.words(error)
    }
  }
  private static func bare(_ given: String) -> String {
    String(given.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
  }
}

extension HouseMember {
  var json: JSONValue {
    var fields: JSONObject = ["part": .string(part)]
    if let set {
      fields["set"] = .array(
        set.map { .object(["ability": .string($0.ability.rawValue), "value": $0.value]) })
    }
    return .object(fields)
  }
}

extension HousePart {
  private static let ofScenes: Set<HouseKind> = [.light, .plug, .switch, .blind, .fan]

  /// How it is now, as acts that bring it back: the light first and the switch last, as the server has it. Empty for what
  /// is no part of how a room looks, and for what does not answer.
  var asItIs: [HouseSetting] {
    guard Self.ofScenes.contains(kind), !isGuarded, reach == .ok else { return [] }
    if moves(.cover), let position {
      return [HouseSetting(ability: .cover, value: .integer(Int64(position)))]
    }
    guard moves(.power), let isPowered else { return [] }
    let power = HouseSetting(ability: .power, value: .string(isPowered ? "on" : "off"))
    guard isPowered else { return [power] }
    let bright =
      moves(.level)
      ? level.map { HouseSetting(ability: .level, value: .integer(Int64($0))) } : nil
    // The level of a fan is its switch.
    if kind == .fan { return [bright ?? power] }
    let light = kind == .light ? LampLight(self)?.setting : nil
    return [light, bright, power].compactMap(\.self)
  }
}
