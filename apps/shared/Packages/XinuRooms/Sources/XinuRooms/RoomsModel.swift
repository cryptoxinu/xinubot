import Foundation
import Observation
import XinuProtocol
import XinuSync

/// The house as the server tells it, for the page, the strip on Home and whatever else draws a tile.
///
/// What a part *is* comes from the device alone. What was asked of it stands beside that until the device has said so,
/// and never in its place: a tile says "Turning on", not "On", and no count takes it in.
@MainActor @Observable
public final class RoomsModel {
  /// Something that is on its way to a part.
  struct Asked: Equatable {
    let id: Int
    let setting: HouseSetting
    /// The server has given it on and waits for the thing, as for a lock.
    var isSent = false
  }

  /// What a tile says for a moment after an act that did not happen.
  enum Note: Equatable {
    /// Nothing left this device.
    case notSent
    /// It left, and nobody knows what became of it.
    case noWord
    case didNotAnswer
    /// Somebody touched the tile of a thing that has been silent for a while.
    case isSilent
    case refused
  }

  public struct Room: Identifiable, Equatable, Sendable {
    public let id: RoomId
    public let name: String
    public let parts: [HousePart]
  }

  let host: any HouseHost
  private let clock: any Clock<Duration>
  private let calendar: Calendar
  private let now: () -> Date
  /// Its parts carry only what the devices told. What is assumed stands in `assumed`.
  private(set) var view: HouseView?
  private(set) var asked: [PartId: Asked] = [:]
  /// What another device, a routine or a bot asked for.
  private(set) var assumed: [PartId: HouseSetting] = [:]
  private(set) var notes: [PartId: Note] = [:]
  /// Nobody has said for a while that things are still so. They are shown as they were, with the time.
  public private(set) var isOld = true
  /// When the server last said how things are.
  public private(set) var asOf: Millis = 0

  /// The thing whose sheet is open.
  public var opened: PartId?
  /// The page of the Mac shows the opened thing itself, under its tile. Otherwise it has a sheet.
  public internal(set) var opensOnPage = false
  public var isAdding = false
  public var showsConnected = false

  @ObservationIgnored private var isLinked = false
  @ObservationIgnored private var count = 0
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var readsAgain = false
  /// What came while a snapshot was on its way, which may be older than this.
  @ObservationIgnored private var during: [(now: HouseNow, at: Millis?)] = []
  @ObservationIgnored private var aging: Task<Void, Never>?
  @ObservationIgnored private var ends: [PartId: Task<Void, Never>] = [:]
  @ObservationIgnored private var fading: [PartId: Task<Void, Never>] = [:]

  /// A short break of the link is not worth a word.
  static let grace: Duration = .seconds(2)
  /// The server answers an act after 3 seconds at the latest, and the way takes a moment.
  static let answerEnd: Duration = .seconds(8)
  /// A lock or a blind may take 30 seconds.
  static let moveEnd: Duration = .seconds(35)
  /// So long a tile says that something did not happen. Then it says again how the thing is.
  static let noteEnd: Duration = .seconds(10)

  public init(
    host: any HouseHost, clock: any Clock<Duration> = ContinuousClock(),
    calendar: Calendar = .autoupdatingCurrent, now: @escaping () -> Date = { .now }
  ) {
    self.host = host
    self.clock = clock
    self.calendar = calendar
    self.now = now
  }

  // MARK: What is shown

  /// What time words are told in.
  var time: HouseTime { HouseTime(now: now(), calendar: calendar) }

  /// Somebody has said what there is, now or before.
  var isKnown: Bool { view != nil }
  public var hasDevices: Bool { view?.parts.isEmpty == false }

  /// Every room in the owner's order, also an empty one. What has no room yet stands at the end.
  public var rooms: [Room] {
    guard let view else { return [] }
    let parts = Dictionary(grouping: view.parts, by: \.room)
      .mapValues { $0.sorted { ($0.order, $0.name, $0.id) < ($1.order, $1.name, $1.id) } }
    let known = Set(view.rooms.map(\.id))
    let loose = parts.filter { $0.key.map { !known.contains($0) } ?? true }.values.flatMap(\.self)
    return view.rooms.sorted { ($0.order, $0.name) < ($1.order, $1.name) }
      .map { Room(id: $0.id, name: $0.name, parts: parts[$0.id] ?? []) }
      + (loose.isEmpty ? [] : [Room(id: "", name: "No room yet", parts: loose)])
  }

  var sum: HouseSum? {
    view.map { HouseSum(parts: $0.parts, place: $0.place, line: $0.line) }
  }

  /// The door that nobody knows about.
  var unconfirmed: HousePart? { isOld ? nil : sum?.unconfirmed }

  func part(_ id: PartId) -> HousePart? { view?.parts.first { $0.id == id } }

  func roomName(of part: HousePart) -> String? {
    view?.rooms.first { $0.id == part.room }?.name
  }

  /// What is on its way to a part: the owner's own act first.
  func doing(_ id: PartId) -> HouseSetting? { asked[id]?.setting ?? assumed[id] }

  /// The things for the strip on Home: what a tap can switch, in the order of the rooms.
  public var often: [HousePart] {
    let all = rooms.flatMap(\.parts)
    let switches = all.filter { !$0.isGuarded && ($0.moves(.power) || $0.moves(.cover)) }
    return Array(switches.prefix(4))
  }

  // MARK: Following

  /// Runs as long as the app is open. It asks for the house when the link is made and when the server says that
  /// something is another, and never because time went by.
  public func follow() async {
    if view == nil, let kept = await host.keptHouse(), view == nil { take(kept) }
    async let heard: Void = listen(to: host.houseNews)
    async let linked: Void = watchLink()
    _ = await (heard, linked)
  }

  private func listen(to news: AsyncStream<HouseNews>) async {
    for await item in news { hear(item) }
  }

  private func watchLink() async {
    let host = host
    for await isLive in Observations({ host.link.isLive }) { link(isLive: isLive) }
  }

  private func hear(_ news: HouseNews) {
    switch news {
    case .linked: link(isLive: true, anew: true)
    case .changed: read()
    case .now(let now, let at):
      if reading != nil { during.append((now, at)) }
      take(now, at)
    }
  }

  private func link(isLive: Bool, anew: Bool = false) {
    let was = isLinked
    isLinked = isLive
    if isLive {
      aging?.cancel()
      aging = nil
      if !was || anew {
        for (id, note) in notes where note == .notSent || note == .noWord { say(nil, of: id) }
        read()
      }
    } else if was {
      aging = Task { [clock] in
        guard (try? await clock.sleep(for: Self.grace)) != nil else { return }
        isOld = true
      }
    }
  }

  /// One at a time. A change while one is on its way asks for one more after it.
  private func read() {
    guard reading == nil else {
      readsAgain = true
      return
    }
    readsAgain = false
    during = []
    reading = Task {
      var tries = 0
      while !Task.isCancelled {
        do {
          let new = try await host.readHouse()
          take(new)
          for (now, at) in during where at ?? .max >= new.asOf { take(now, at) }
          if isLinked { isOld = false }
          await host.keep(new)
          break
        } catch {
          tries += 1
          guard isLinked, tries < 3, (try? await clock.sleep(for: .seconds(1))) != nil else {
            break
          }
        }
      }
      reading = nil
      during = []
      if readsAgain { read() }
    }
  }

  /// The whole house, in the place of what was known.
  func take(_ new: HouseView) {
    var new = new
    var assumed: [PartId: HouseSetting] = [:]
    for index in new.parts.indices {
      let id = new.parts[index].id
      let (told, setting) = split(new.parts[index].state, before: part(id)?.state ?? [])
      new.parts[index].state = told
      assumed[id] = new.parts[index].asked ?? setting
    }
    view = new
    asOf = max(asOf, new.asOf)
    self.assumed = assumed
    let ids = Set(new.parts.map(\.id))
    asked = asked.filter { ids.contains($0.key) }
    notes = notes.filter { ids.contains($0.key) }
    if let opened, !ids.contains(opened) { self.opened = nil }
    new.parts.forEach(settle)
  }

  /// What some parts are now.
  private func take(_ now: HouseNow, _ at: Millis?) {
    guard view != nil else { return }
    if let at { asOf = max(asOf, at) }
    for new in now.parts {
      guard let index = view?.parts.firstIndex(where: { $0.id == new.id }),
        var part = view?.parts[index]
      else { continue }
      let before = part
      take(new, into: &part)
      if part != before { view?.parts[index] = part }
      if part.state.map(\.value) != before.state.map(\.value) || part.answers != before.answers {
        say(nil, of: new.id)
      }
      settle(part)
    }
    // A part that is not here yet came with this frame, or more than values is another.
    let isNew = now.parts.contains { part($0.id) == nil }
    if now.again == true || isNew { read() }
  }

  private func take(_ new: HousePartNow, into part: inout HousePart) {
    let (told, setting) = split(new.state, before: part.state)
    assumed[new.id] = new.asked ?? setting
    // The server asks it nothing any more, so the ring ends: it is there, it is stuck or it said nothing.
    if part.asked != nil, new.asked == nil, asked[new.id]?.isSent == true { end(new.id) }
    (part.state, part.asked) = (told, new.asked)
    (part.reach, part.since) = (new.reach, new.since)
  }

  /// Takes apart what a device told and what is only assumed. In the place of an assumed value stays the last one that
  /// was told, so that nothing is lost when the act fails.
  private func split(
    _ states: [HouseState], before: [HouseState]
  ) -> (told: [HouseState], assumed: HouseSetting?) {
    var setting: HouseSetting?
    let told = states.compactMap { state -> HouseState? in
      guard state.source == .assumed else { return state }
      setting = HouseSetting(ability: state.ability, value: state.value)
      return before.first { $0.ability == state.ability }
    }
    return (told, setting)
  }

  /// The device has said what was asked of it.
  private func settle(_ part: HousePart) {
    guard let setting = asked[part.id]?.setting, let told = part.told(setting.ability),
      part.answers, setting.isMet(by: told)
    else { return }
    end(part.id)
  }

  // MARK: Acting

  /// There is a way to the server, or one that broke a moment ago and is being made again.
  private var canAct: Bool { host.link.isLive || (host.link == .connecting && !isOld) }

  /// A tap on a tile. It switches what can be switched, and opens the thing where a tap must not act or nobody knows
  /// how it is.
  public func tap(_ id: PartId) {
    guard let part = part(id) else { return }
    if part.isGuarded {
      opened = id
      return
    }
    guard canAct else { return say(.notSent, of: id) }
    guard part.answers else { return say(.isSilent, of: id) }
    // The other way round while something is on its way: a second tap takes the first one back.
    var wanted = part
    if let doing = doing(id) {
      wanted.state.removeAll { $0.ability == doing.ability }
      wanted.state.append(
        HouseState(
          ability: doing.ability, value: doing.asTold(before: part.told(doing.ability)), at: 0,
          source: .assumed))
    }
    if let setting = wanted.flip { act(id, setting) } else { opened = id }
  }

  /// Asks for one value. The tile shows at once that it is on its way.
  public func act(_ id: PartId, _ setting: HouseSetting) {
    guard canAct else { return say(.notSent, of: id) }
    count += 1
    let ask = Asked(id: count, setting: setting)
    say(nil, of: id)
    asked[id] = ask
    end(id, ask, after: Self.answerEnd, note: .noWord)
    Task {
      do {
        let answer = try await host.act(id, setting)
        finish(id, ask, answer.outcomes.first { $0.part == id })
      } catch HouseError.notSent {
        stop(id, ask, .notSent)
      } catch HouseError.refused(let code) {
        stop(id, ask, code == .houseNoAnswer ? .didNotAnswer : .refused)
      } catch {
        stop(id, ask, .noWord)
      }
    }
  }

  private func finish(_ id: PartId, _ ask: Asked, _ outcome: HouseActOutcome?) {
    guard asked[id] == ask else { return }
    var ask = ask
    switch outcome?.result.rawValue {
    case "confirmed":
      // The device has said so. Its own word may come a moment later over the stream.
      end(id)
      guard let index = view?.parts.firstIndex(where: { $0.id == id }) else { return }
      var state = view?.parts[index].state ?? []
      let before = state.first { $0.ability == ask.setting.ability }
      state.removeAll { $0.ability == ask.setting.ability }
      state.append(
        HouseState(
          ability: ask.setting.ability, value: ask.setting.asTold(before: before?.value),
          at: outcome?.at ?? asOf, source: .set))
      view?.parts[index].state = state
    case "sent":
      // It moves. The stream tells when it is there.
      ask.isSent = true
      asked[id] = ask
      end(id, ask, after: Self.moveEnd, note: .didNotAnswer)
    // Of a thing that is stuck its own word says so.
    case "replaced", "failed": stop(id, ask, nil)
    case "refused": stop(id, ask, .refused)
    default: stop(id, ask, .didNotAnswer)
    }
  }

  private func stop(_ id: PartId, _ ask: Asked, _ note: Note?) {
    guard asked[id] == ask else { return }
    end(id)
    say(note, of: id)
  }

  private func say(_ note: Note?, of id: PartId) {
    fading.removeValue(forKey: id)?.cancel()
    notes[id] = note
    guard note != nil else { return }
    fading[id] = Task { [clock] in
      guard (try? await clock.sleep(for: Self.noteEnd)) != nil else { return }
      say(nil, of: id)
    }
  }

  private func end(_ id: PartId) {
    asked[id] = nil
    ends.removeValue(forKey: id)?.cancel()
  }

  /// No ring turns for ever: after this time it is not on its way any more, and the house is read again.
  private func end(_ id: PartId, _ ask: Asked, after time: Duration, note: Note) {
    ends[id]?.cancel()
    ends[id] = Task { [clock] in
      guard (try? await clock.sleep(for: time)) != nil, asked[id] == ask else { return }
      asked[id] = nil
      ends[id] = nil
      say(note, of: id)
      read()
    }
  }

  /// "Check again": one question to the device, for what it did not confirm.
  public func check(_ id: PartId) async {
    do {
      let new = try await host.check(id)
      guard let index = view?.parts.firstIndex(where: { $0.id == id }), var part = part(id) else {
        return
      }
      say(nil, of: id)
      take(
        HousePartNow(
          id: id, reach: new.reach, since: new.since, state: new.state, asked: new.asked),
        into: &part)
      view?.parts[index] = part
    } catch HouseError.notSent {
      say(.notSent, of: id)
    } catch HouseError.noWord {
      say(.noWord, of: id)
    } catch {
      say(.didNotAnswer, of: id)
    }
  }
}

// MARK: Words

extension RoomsModel {
  /// The one sentence above the rooms.
  var sentence: String {
    let canCome = host.link.isLive || host.link == .connecting
    guard let sum else { return canCome ? HouseWords.reconnecting : HouseWords.noWay }
    guard isOld, hasDevices else { return sum.sentence }
    return canCome
      ? HouseWords.reconnecting : "\(HouseWords.noWay) This is how it was \(time.at(asOf))."
  }

  /// The line of the strip on Home.
  var shortLine: String {
    guard isOld else { return sum?.short ?? "" }
    return host.link.isLive || host.link == .connecting ? "Reconnecting" : "No way to the server"
  }

  /// "2 on", or how many things there are where nobody can say what is on. Nil where nothing is on.
  func count(of room: Room) -> String? {
    if room.parts.isEmpty { return "Nothing here yet" }
    if isOld || !room.parts.contains(where: \.answers) { return Self.things(room.parts.count) }
    let on = HouseSum.on(room.parts)
    return on == 0 ? nil : "\(on) on"
  }

  static func things(_ count: Int) -> String {
    count == 1 ? "1 thing" : "\(count) things"
  }

  /// At the end of the page: "13 things in 6 rooms".
  var countLine: String {
    let count = view?.parts.count ?? 0
    let rooms = rooms.count { !$0.id.isEmpty && !$0.parts.isEmpty }
    let things = Self.things(count)
    return rooms == 0 ? things : "\(things) in \(rooms == 1 ? "1 room" : "\(rooms) rooms")"
  }

  func look(of part: HousePart) -> TileLook {
    TileLook(
      part, room: roomName(of: part), doing: doing(part.id), note: notes[part.id], isOld: isOld,
      asOf: asOf, time: time)
  }
}

#if DEBUG
  extension RoomsModel {
    /// For pictures: a house that was read a moment ago, or that nobody has heard of for a while.
    func show(_ house: HouseView) {
      take(house)
      isOld = false
    }
    func grewOld() { isOld = true }
  }
#endif
