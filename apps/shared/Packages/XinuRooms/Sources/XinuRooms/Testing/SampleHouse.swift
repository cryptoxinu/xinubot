#if DEBUG
  import Foundation
  import XinuProtocol

  /// Invented houses for tests, previews and the demo: the one of the design with 13 things, a small and a large one.
  public struct SampleHouse: Sendable {
    /// Thursday, 19:10 in Greenwich.
    public static let evening: Millis = 1_803_582_600_000
    public static let now = Date(timeIntervalSince1970: Double(evening) / 1000)
    public private(set) var view: HouseView
    private let now: Millis

    public init(now: Millis = evening) {
      self.now = now
      view = HouseView(
        asOf: now, place: .here, line: "", rooms: [], parts: [], groups: [], links: [],
        candidates: [], names: [],
        counts: HouseCounts(on: 0, noAnswer: 0, candidates: 0, hubs: 0, speakers: 0))
    }

    /// The house of `docs/design/smart-home.html`.
    public static func design(now: Millis = evening) -> SampleHouse {
      var house = SampleHouse(now: now)
      house.room("Hall") {
        $0.light("Hall light", level: 80, light: 3500)
        $0.part("Front door", .lock, [(.lock, .string("locked"))])
      }
      house.room("Living room") {
        $0.light("Big lamp", level: 62, light: 2700)
        $0.part(
          "Shelf strip", .light,
          [
            (.power, .string("on")), (.level, .integer(40)),
            (.white, .integer(2700)),
            (.colour, .object(["hue": .integer(175), "saturation": .integer(92)])),
          ])
        // It shines in a colour since then, and in no white.
        $0.change("Shelf strip") { $0.state[2].at -= 60_000 }
        $0.part("Speaker", .speaker, [(.power, .string("off"))])
        $0.part("Fish tank", .plug, [(.power, .string("on"))])
        $0.change("Fish tank") { $0.leaveAlone = true }
      }
      house.room("Kitchen") {
        $0.light("Counter lights", level: 100, light: 4500)
        $0.part("Coffee machine", .plug, [(.power, .string("off"))])
      }
      house.room("Bedroom") {
        $0.light("Bedside lamp", level: nil, light: 2700)
        $0.part(
          "Heating", .thermostat,
          [
            (.target, .integer(210)), (.sensor, .object(["temperature": .integer(215)])),
          ])
      }
      house.room("Study") {
        $0.light("Desk lamp", level: nil, light: nil)
        $0.change("Desk lamp") {
          ($0.reach, $0.since) = (.noAnswer, now - 5 * 3_600_000 - 8 * 60_000)
        }
      }
      house.room("Outside") {
        $0.light("Porch light", level: nil, light: nil)
        $0.part(
          "Garage door", .garage,
          [(.cover, .object(["position": .integer(0), "moving": .bool(false)]))])
        // Nothing sees who stands in the way.
        $0.change("Garage door") { $0.limits.tellsOnly = [.cover] }
      }
      return house
    }

    public static let lake: DeviceId = "dev_01JZ0000000000000000000LAP"
    /// A small house at home, and one at a lake, in which another Mac of the owner stands.
    public static func two(now: Millis = evening) -> SampleHouse {
      var house = small(now: now)
      let own = house.view.parts.count
      house.room("Porch") {
        $0.light("Reading lamp", level: 30, light: 2700)
        $0.part("Lake door", .lock, [(.lock, .string("locked"))])
      }
      for index in house.view.parts.indices.dropFirst(own) { house.view.parts[index].home = lake }
      house.view.rooms[house.view.rooms.count - 1].home = lake
      house.view.homes = [
        HouseElsewhere(id: lake, name: "Lake house", place: .here, line: "1 thing is on.")
      ]
      return house
    }

    /// The same house with two scenes and a group.
    public static func arranged(now: Millis = evening) -> SampleHouse {
      var house = design(now: now)
      let low = HouseSetting(ability: .level, value: .integer(20))
      let off = HouseSetting(ability: .power, value: .string("off"))
      house.group("Evening", .scene, ["Big lamp", "Shelf strip"], set: [low])
      house.group(
        "Good night", .scene, ["Hall light", "Big lamp", "Shelf strip", "Counter lights"],
        set: [off])
      house.group("Downstairs", .group, ["Hall light", "Big lamp", "Counter lights"])
      return house
    }

    /// Three speakers: two play the same, and the third is still.
    public static func speakers(now: Millis = evening) -> SampleHouse {
      var house = SampleHouse(now: now)
      for name in ["Kitchen", "Living room", "Bedroom"] {
        house.room(name) {
          $0.part("\(name) speaker", .speaker, [(.media, .object(["play": .string("paused")]))])
          $0.change("\(name) speaker") {
            $0.ofAccount = true
            $0.limits.plays = [.next, .radio, .together, .step]
            $0.state[0].value = .object([
              "play": .string("paused"), "volume": .integer(18), "with": .array([]),
            ])
          }
        }
      }
      let both = ["Kitchen speaker", "Living room speaker"]
      for (name, other) in zip(both, both.reversed()) {
        let with = house.id(other)
        house.change(name) {
          $0.state[0].value = .object([
            "play": .string("playing"), "title": .string("Blue Morning"),
            "by": .string("The Samples"), "volume": .integer(24), "with": .array([.string(with)]),
          ])
        }
      }
      return house
    }

    /// The same with names and titles as long as they come, a station, and a speaker that is off.
    public static func speakersWithLongNames(now: Millis = evening) -> SampleHouse {
      var house = speakers(now: now)
      for name in ["Children’s room", "Terrace and winter garden", "Workshop"] {
        house.room(name) {
          $0.part("\(name) speaker", .speaker, [(.media, .object(["play": .string("paused")]))])
          $0.change("\(name) speaker") {
            $0.ofAccount = true
            $0.limits.plays = [.next, .radio, .together, .step]
            $0.state[0].value = .object([
              "play": .string("paused"), "volume": .integer(18), "with": .array([]),
            ])
          }
        }
      }
      let both: [(name: String, volume: Int64)] = [
        ("Children’s room speaker", 50), ("Terrace and winter garden speaker", 18),
      ]
      for (speaker, other) in zip(both, both.reversed()) {
        let with = house.id(other.name)
        house.change(speaker.name) {
          $0.state[0].value = .object([
            "play": .string("playing"), "volume": .integer(speaker.volume),
            "with": .array([.string(with)]),
            "title": .string("Suite for Strings and a Very Small Orchestra, Second Movement"),
            "by": .string("The Samples with the Choir of the Old Town and Many Friends"),
          ])
        }
      }
      house.change("Workshop speaker") {
        $0.state[0].value = .object([
          "play": .string("playing"), "volume": .integer(0), "with": .array([]),
          "radio": .bool(true), "title": .string("Sample Radio"),
        ])
      }
      house.change("Bedroom speaker") { ($0.reach, $0.since) = (.noAnswer, now - 5 * 3_600_000) }
      return house
    }

    /// The first evening: two lamps and a plug, and no room for the plug yet.
    public static func small(now: Millis = evening) -> SampleHouse {
      var house = SampleHouse(now: now)
      house.room("Living room") {
        $0.light("Reading lamp", level: 45, light: 2700)
        $0.light("Window lamp", level: nil, light: nil)
      }
      house.part("Plug", .plug, [(.power, .string("off"))])
      return house
    }

    /// Sixty things in twelve rooms, with long names and a bit of everything.
    public static func large(now: Millis = evening) -> SampleHouse {
      var house = SampleHouse(now: now)
      let rooms = [
        "Hall", "Living room", "Kitchen", "Dining room", "Bedroom", "Children’s room",
        "Guest room", "Study", "Bathroom", "Cellar and workshop", "Terrace and garden", "Garage",
      ]
      for (index, room) in rooms.enumerated() {
        house.room(room) {
          $0.light("Ceiling light", level: index % 3 == 0 ? nil : 20 + index * 7, light: 3500)
          $0.light("Lamp beside the window", level: index % 2 == 0 ? 35 : nil, light: 2200)
          $0.part(
            "Blind", .blind,
            [
              (
                .cover,
                .object(["position": .integer(Int64(index * 9 % 101)), "moving": .bool(false)])
              )
            ])
          $0.part(
            "Heating", .thermostat,
            [
              (.target, .integer(Int64(180 + index * 5))),
              (.sensor, .object(["temperature": .integer(Int64(176 + index * 5))])),
            ])
          $0.part(
            index % 2 == 0 ? "Window" : "Plug behind the shelf", index % 2 == 0 ? .sensor : .plug,
            index % 2 == 0
              ? [(.sensor, .object(["contact": .bool(index != 4)]))]
              : [(.power, .string("on")), (.energy, .object(["watts": .integer(12)]))])
        }
      }
      return house
    }

    /// What can be heard at home and is not in the house: a new plug, three things of another home app, two bridges.
    /// As the server tells it on the first evening, when nothing is new to it because everything is.
    public static let heard: [HouseCandidate] = [
      HouseCandidate(
        key: "matter:new", driver: "matter", sign: "matter_new", shown: "Tavo Mini P110",
        way: .code, says: "speaks Matter, and is ready to be added with its code", isNew: false,
        kind: .plug),
      heard("a"), heard("b"), heard("c"),
      HouseCandidate(
        key: "home:1", driver: "mdns", sign: "apple_home", shown: "Bridge 2", way: .none,
        says: "A bridge in Apple Home, 'Bridge 2'. I cannot see what is behind it.", isNew: false),
    ]

    private static func heard(_ key: String) -> HouseCandidate {
      HouseCandidate(
        key: "matter:\(key)", driver: "matter", sign: "matter", shown: "", way: .code,
        says: "speaks Matter, in another home app", isNew: false)
    }

    // MARK: Building

    public mutating func room(_ name: String, _ fill: (inout SampleHouse) -> Void) {
      let id = "rm_\(Self.ulid(view.rooms.count + 1))"
      view.rooms.append(HouseRoom(id: id, name: name, order: view.rooms.count))
      let before = view.parts.count
      fill(&self)
      for index in view.parts.indices.dropFirst(before) { view.parts[index].room = id }
    }

    public mutating func light(_ name: String, level: Int?, light: Int?) {
      var told: [(HouseAbility, JSONValue)] = [
        (.power, .string(level == nil ? "off" : "on")), (.level, .integer(Int64(level ?? 100))),
      ]
      if let light { told.append((.white, .integer(Int64(light)))) }
      part(name, .light, told)
    }

    public mutating func part(
      _ name: String, _ kind: HouseKind, _ told: [(ability: HouseAbility, value: JSONValue)]
    ) {
      let number = view.parts.count + 1
      let isGuarded = [HouseKind.lock, .garage, .gate, .alarm].contains(kind)
      view.parts.append(
        HousePart(
          id: "prt_\(Self.ulid(number))", device: "dev_\(Self.ulid(number))", name: name,
          nameBy: .owner, kind: kind, icon: kind.rawValue, abilities: told.map(\.ability),
          state: told.map {
            HouseState(
              ability: $0.ability, value: $0.value, at: now - 28 * 60_000, source: .told)
          }, reach: .ok, since: now - 86_400_000, class: isGuarded ? .guarded : .open, choice: .ask,
          limits: kind == .thermostat ? HouseLimits(min: 160, max: 250) : HouseLimits(),
          leaveAlone: false, order: number))
    }

    public mutating func group(
      _ name: String, _ kind: HouseGroup.Kind, _ things: [String], set: [HouseSetting]? = nil
    ) {
      view.groups.append(
        HouseGroup(
          id: "grp_\(Self.ulid(view.groups.count + 1))", name: name, kind: kind,
          members: things.map { HouseMember(part: id($0), set: set) }))
    }

    public mutating func change(_ name: String, _ change: (inout HousePart) -> Void) {
      for index in view.parts.indices where view.parts[index].name == name {
        change(&view.parts[index])
      }
    }

    public mutating func change(_ change: (inout HouseView) -> Void) { change(&view) }

    public func id(_ name: String) -> PartId {
      view.parts.first { $0.name == name }?.id ?? ""
    }

    static func ulid(_ number: Int) -> String {
      let digits = String(number)
      return "01JZ" + String(repeating: "0", count: 22 - digits.count) + digits
    }
  }
#endif
