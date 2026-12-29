import Foundation
import XinuProtocol
import XinuRooms
import XinuShared
import XinuSync

// The house for what stands outside the app: how its widgets and controls get it, and what a tap on them brings about.

extension HouseDoor {
  convenience init(client: Client, surfaces: SurfaceDesk) {
    self.init(
      read: {
        // On a locked phone only the file can be read. Without a widget there is none, and then the house is asked.
        if let shown = surfaces.shownHouse { return shown }
        let house: HouseView? =
          if let kept = await client.keptHouse() { kept } else { await client.houseOutside() }
        return house.map { ShownHouse($0, at: Date()) }
      },
      act: { ask in
        let answer = await client.atHome(OutsideAct(ask))
        let names = answer.house.map { ShownHouse($0, at: Date()) } ?? surfaces.shownHouse
        let said = HouseSaid(answer.end, of: ask, in: names)
        await surfaces.write(
          answer.house, trouble: said.end == .done ? nil : said.words, of: ask.part)
        return said
      },
      open: { client.destination = $0.part.map(AppLink.part) ?? .rooms })
  }
}

extension OutsideAct {
  init(_ ask: HouseWish) {
    self =
      switch ask {
      case .power(let id, let isOn): .power(id, on: isOn)
      case .lock(let id): .lock(id)
      case .scene(let id): .scene(id)
      }
  }
}

extension HouseSaid {
  /// Nothing is called done that the thing itself has not said.
  init(_ end: OutsideEnd, of ask: HouseWish, in house: ShownHouse?) {
    let part = { (id: String) in house?.parts.first { $0.id == id }?.name ?? "It" }
    switch end {
    case .done:
      let words =
        switch ask {
        case .power(let id, let isOn): "\(part(id)) is \(isOn ? "on" : "off")."
        case .lock(let id): "\(part(id)) is locked."
        case .scene(let id):
          "\(house?.scenes.first { $0.id == id }?.name ?? "The scene") is set."
        }
      self.init(end: .done, words: words)
    case .underWay:
      // Of a lock that was only asked nobody may think that it is locked.
      let words =
        if case .lock(let id) = ask { "\(part(id)) was asked to lock." } else { "On its way." }
      self.init(end: .done, words: words)
    case .silent(let names):
      self.init(end: .failed, words: "\(names.first ?? "It") did not answer.")
    case .needsApp:
      self.init(end: .needsApp, words: "This needs you in Xinu Bot.")
    case .isGone:
      self.init(end: .failed, words: "It is not in your house any more.")
    case .noWay:
      self.init(end: .failed, words: "No way to the server.")
    case .noWord:
      self.init(end: .failed, words: "Not known whether it was done.")
    case .refused(let words):
      self.init(end: .failed, words: words ?? "That did not work.")
    case .unpaired:
      self.init(end: .failed, words: "This iPhone is not paired yet. Open Xinu Bot to do that.")
    }
  }
}

extension ShownHouse {
  @MainActor
  init(_ house: HouseView, at now: Date, trouble: Trouble? = nil) {
    let rooms = Dictionary(house.rooms.map { ($0.id, $0.name) }, uniquingKeysWith: { $1 })
    let places = Dictionary(house.parts.map { ($0.id, $0.room) }, uniquingKeysWith: { $1 })
    self.init(
      parts: HouseGlance.parts(of: house, time: HouseTime(now: now)).map { part in
        Part(
          id: part.id, name: part.name, room: (places[part.id] ?? nil).flatMap { rooms[$0] },
          symbol: part.symbol, line: part.line, state: State(part.look), isOn: part.isOn,
          act: Act(part.act))
      }, scenes: HouseGlance.scenes(of: house).map { Scene(id: $0.id, name: $0.name) },
      trouble: trouble)
  }
}

extension ShownHouse.State {
  init(_ look: GlancePart.Look) {
    self =
      switch look {
      case .on: .on
      case .off: .off
      case .silent: .silent
      case .unknown: .unknown
      }
  }
}

extension ShownHouse.Act {
  init(_ act: GlancePart.Act) {
    self =
      switch act {
      case .switches: .switches
      case .locks: .locks
      case .none: .none
      }
  }
}
