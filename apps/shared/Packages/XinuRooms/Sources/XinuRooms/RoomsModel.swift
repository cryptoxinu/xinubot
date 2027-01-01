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
    let volumeBefore: Int?
    /// The server has given it on and waits for the thing, as for a lock.
    var isSent = false
  }

  /// What a tile says for a moment after an act that did not happen.
  enum Note: Equatable {
    /// Nothing left this device.
    case notSent
    /// It left, and nobody knows what became of it.
    case noWord
    /// With the words of the server for it, when it has any.
    case didNotAnswer(String?)
    /// It was asked, and has ended without a word on whether it was done.
    case didNotConfirm
    /// Somebody touched the tile of a thing that has been silent for a while.
    case isSilent
    case refused(String?)
    /// It was done, and more came of it: another room was turned down, or one could not be checked.
    case done(String)
  }

  /// Which later speaker reports can belong to the same unsuccessful act.
  private enum MediaNote: Equatable {
    case failed, refusedVolume, done
  }

  public struct Room: Identifiable, Equatable, Sendable {
    public let id: RoomId
    public let name: String
    public let parts: [HousePart]
    /// The house elsewhere that it is in. Nil: that of the server.
    public var home: DeviceId?
    /// It stands for the things that have no room yet.
    var isLoose = false
  }

  let host: any HouseHost
  private let clock: any Clock<Duration>
  private let calendar: Calendar
  private let now: () -> Date
  /// What the house has said. Nothing is drawn from it but through `view`.
  @ObservationIgnored private var told = HouseTold()
  /// The house as it may be shown: each part with its last word, and in its reach how sure that is.
  private(set) var view: HouseView?
  private(set) var asked: [PartId: Asked] = [:]
  /// The face is asked for this one.
  private(set) var signing: PartId?
  /// It is being said whether the network of the server is home, and why that did not go through.
  private(set) var isSayingHome = false
  private(set) var homeProblem: String?
  /// What another device, a routine or a bot asked for.
  private(set) var assumed: [PartId: HouseSetting] = [:]
  /// A refused assumption can outlive the note, until the house takes it back or replaces it.
  private var refusedVolumes: [PartId: HouseSetting] = [:]
  private var notes: [PartId: (note: Note, media: MediaNote?)] = [:]
  /// The house has not said since the link was made that things are still so. A lock is not called locked then.
  public private(set) var isOld = true
  /// It has not said so for longer than a moment. All things are shown as they were, with the time.
  private(set) var isStale = true
  /// When the server last said how things are.
  public private(set) var asOf: Millis = 0

  /// The thing whose sheet is open.
  public var opened: PartId? {
    didSet {
      if let oldValue, oldValue != opened, notes[oldValue]?.media == .refusedVolume {
        say(nil, of: oldValue)
      }
    }
  }
  /// The card whose tile opened it, or nil for the page. In the window of the Mac it opens under that tile.
  private(set) var openedOn: String?
  public var isAdding = false
  public var showsConnected = false
  /// Whether this phone says when its owner is home.
  public var showsHome = false
  /// The rooms, groups and scenes, and what is changed in them.
  @ObservationIgnored public private(set) lazy var arranging = Arranging(self)
  /// An adding whose page was closed. It goes on, and its end is kept for the page.
  var left: AddingModel?

  /// Opens the sheet on which the owner signs. The app has it, not this page.
  @ObservationIgnored public var signs: ((OwnerBody) -> Void)?

  @ObservationIgnored private var isFollowed = false
  @ObservationIgnored private var isLinked = false
  /// Those who wait for a way to the server.
  @ObservationIgnored private var ways: [CheckedContinuation<Bool, Never>] = []
  @ObservationIgnored private var count = 0
  @ObservationIgnored private var reading: Task<Void, Never>?
  /// Counts the wishes for a reading. One reading answers all that came before it.
  @ObservationIgnored private var wanted = 0
  @ObservationIgnored private var done = 0
  @ObservationIgnored private var readers: [(wish: Int, go: CheckedContinuation<Void, Never>)] = []
  @ObservationIgnored private var lastRead = Date.distantPast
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
  /// What was read so long ago is read again for a page that opens: a line can be dead without having said so.
  static let readEnd: TimeInterval = 15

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
  public var isKnown: Bool { view != nil }
  public var hasDevices: Bool { view?.parts.isEmpty == false }

  /// The rooms of the house of the server, and after them those of each house elsewhere.
  public var rooms: [Room] {
    rooms(in: nil) + elsewhere.flatMap { rooms(in: $0.id) }
  }

  /// The houses of the owner in which another Mac of theirs stands (R-683).
  public var elsewhere: [HouseElsewhere] { view?.homes ?? [] }
  /// The houses to choose from, by name. Empty while there is one alone.
  var houses: [(home: DeviceId?, name: String)] {
    elsewhere.isEmpty ? [] : [(nil, "Home")] + elsewhere.map { ($0.id, $0.name) }
  }

  func parts(in home: DeviceId?) -> [HousePart] {
    (view?.parts ?? []).filter { $0.home == home }
  }

  /// Every room in the owner's order, also an empty one. What has no room yet stands at the end.
  func rooms(in home: DeviceId?) -> [Room] {
    guard let view else { return [] }
    let parts = Dictionary(grouping: self.parts(in: home), by: \.room)
      .mapValues { $0.sorted { ($0.order, $0.name, $0.id) < ($1.order, $1.name, $1.id) } }
    let known = Set(view.rooms.map(\.id))
    let loose = parts.filter { $0.key.map { !known.contains($0) } ?? true }.values.flatMap(\.self)
    return view.rooms.filter { $0.home == home }
      .sorted { ($0.order, $0.name) < ($1.order, $1.name) }
      .map { Room(id: $0.id, name: $0.name, parts: parts[$0.id] ?? [], home: home) }
      + (loose.isEmpty
        ? []
        : [
          Room(id: home ?? "", name: "No room yet", parts: loose, home: home, isLoose: true)
        ])
  }

  var sum: HouseSum? {
    view.map { HouseSum(parts: parts(in: nil), place: $0.place, line: $0.line) }
  }

  /// A house elsewhere, whose Mac answers and stands in it.
  func sum(of home: HouseElsewhere) -> HouseSum? {
    guard home.place == .here, !isStale else { return nil }
    return HouseSum(parts: parts(in: home.id), place: .here, line: home.line)
  }

  /// The network that the server stands in, while it is not called home. What was so before is no question of now.
  var network: HouseNetwork? { isStale ? nil : view?.network }

  /// The door that nobody knows about.
  var unconfirmed: HousePart? { isStale ? nil : sum?.unknown.first }

  func part(_ id: PartId) -> HousePart? { view?.parts.first { $0.id == id } }

  func roomName(of part: HousePart) -> String? {
    let room = view?.rooms.first { $0.id == part.room }?.name
    let words = [room, houseName(part.home)].compactMap(\.self)
    return words.isEmpty ? nil : words.joined(separator: ", ")
  }

  /// Nil for the house of the server, whose name nobody needs.
  func houseName(_ home: DeviceId?) -> String? {
    home.flatMap { home in elsewhere.first { $0.id == home }?.name }
  }

  /// What is on its way to a part: the owner's own act first.
  func doing(_ id: PartId) -> HouseSetting? {
    asked[id]?.setting ?? (refusedVolumes[id] == nil ? assumed[id] : nil)
  }

  /// What stands beside the rooms: devices that have not said yet what they are.
  var bare: [HouseDevice] { view?.bare ?? [] }

  /// The things for the strip on Home: what a tap can switch, first those that the owner uses most and then in the order
  /// of the rooms. What is to be left alone is never one tap away.
  public var often: [HousePart] {
    // What stands in another house is not one tap away from the list of bots, unless there is nothing at home.
    let home = rooms(in: nil).flatMap(\.parts)
    let all = home.isEmpty ? rooms.flatMap(\.parts) : home
    let switches = all.filter {
      !$0.isGuarded && !$0.leaveAlone && ($0.moves(.power) || $0.moves(.cover))
    }
    let used = (view?.often ?? []).compactMap { id in switches.first { $0.id == id } }
    return Array((used + switches.filter { !used.contains($0) }).prefix(4))
  }

  // MARK: Following

  /// Runs as long as the app is open. It asks for the house when the link is made and when the server says that
  /// something is another, and never because time went by.
  public func follow() async {
    isFollowed = true
    if view == nil, let kept = await host.keptHouse(), view == nil {
      // From before this start, so it is no word of now.
      told.take(kept, age: told.age - 1)
      show()
    }
    async let heard: Void = listen(to: host.houseNews)
    async let linked: Void = watchLink()
    _ = await (heard, linked)
    stops()
  }

  /// The app was locked or closed. Nothing is read or waited for any more, and whoever waits is told so.
  private func stops() {
    (isFollowed, isLinked) = (false, false)
    reading?.cancel()
    aging?.cancel()
    for timer in [ends, fading].flatMap(\.values) { timer.cancel() }
    (reading, aging, ends, fading) = (nil, nil, [:], [:])
    (asked, notes, left) = ([:], [:], nil)
    told.gaveUp()
    told.breaks()
    isStale = true
    show()
    answer(upTo: .max)
    tellWaiting(hasWay: false)
  }

  /// Waits until there is a way to the server. False when nobody follows the house any more.
  func hasWay() async -> Bool {
    if isLinked || !isFollowed { return isFollowed }
    return await withCheckedContinuation { ways.append($0) }
  }

  private func tellWaiting(hasWay: Bool) {
    let waiting = ways
    ways = []
    for one in waiting { one.resume(returning: hasWay) }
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
    case .doubtful: opens()
    case .now(let now, let at):
      for part in now.parts { take(part, at: at) }
      if now.again == true { read() }
    }
  }

  private func link(isLive: Bool, anew: Bool = false) {
    let was = isLinked
    isLinked = isLive
    guard was != isLive || (isLive && anew) else { return }
    told.breaks()
    age()
    show()
    if isLive {
      for (id, entry) in notes where entry.note == .notSent || entry.note == .noWord {
        say(nil, of: id)
      }
      read()
      tellWaiting(hasWay: true)
    }
  }

  /// For a page that opens, an app that comes to the front and a line that may be dead: what is shown is of now, or says
  /// that it is not.
  func opens() {
    guard isLinked, now().timeIntervalSince(lastRead) > Self.readEnd else { return }
    age()
    if reading == nil { read() }
  }

  /// Without a word of the whole house within a moment, all of it is shown as it was.
  private func age() {
    guard aging == nil, !isStale else { return }
    aging = Task { [clock] in
      guard (try? await clock.sleep(for: Self.grace)) != nil else { return }
      aging = nil
      isStale = true
      told.doubts()
      show()
    }
  }

  /// One at a time. A change while one is on its way asks for one more after it.
  private func read() {
    wanted += 1
    guard reading == nil else { return }
    told.asks()
    reading = Task { [wanted] in await readAll(for: wanted) }
  }

  /// Until every wish is answered. What fails is tried again as long as there is a link.
  private func readAll(for first: Int) async {
    var (wish, tries) = (first, 0)
    while true {
      let age = told.age
      do {
        let new = try await host.readHouse()
        if Task.isCancelled { return }
        take(new, age: age)
        (done, tries) = (wish, 0)
        answer(upTo: wish)
        await host.keep(new)
      } catch {
        if Task.isCancelled { return }
        told.gaveUp()
        answer(upTo: wish)
        tries += 1
        guard isLinked, (try? await clock.sleep(for: .seconds(tries < 3 ? 1 : 5))) != nil,
          isLinked
        else { break }
      }
      guard done < wanted, !Task.isCancelled else { break }
      wish = wanted
      told.asks()
    }
    if Task.isCancelled { return }
    answer(upTo: .max)
    reading = nil
  }

  /// Reads the house after something was changed in it, and returns when it was tried. What fails is tried again by
  /// itself.
  func readAgain() async {
    read()
    let wish = wanted
    await withCheckedContinuation { readers.append((wish, $0)) }
  }

  private func answer(upTo wish: Int) {
    let ended = readers.filter { $0.wish <= wish }
    readers.removeAll { $0.wish <= wish }
    for reader in ended { reader.go.resume() }
  }

  /// The whole house, in the place of what was known.
  private func take(_ new: HouseView, age: Int) {
    told.take(new, age: age)
    if told.isWhole {
      aging?.cancel()
      (aging, isStale, lastRead) = (nil, false, now())
    }
    show()
    let ids = Set(new.parts.map(\.id))
    asked = asked.filter { ids.contains($0.key) }
    notes = notes.filter { ids.contains($0.key) }
    if let opened, !ids.contains(opened) { self.opened = nil }
    told.view?.parts.forEach(settle)
  }

  /// What one part is now.
  private func take(_ new: HousePartNow, at: Millis?, age: Int? = nil) {
    switch told.take(new, at: at, age: age) {
    // It is not here yet: it came with this word, or more than values is another.
    case .unknownPart: read()
    // Words that contradict each other, out of their order: the house is asked which one holds.
    case .older(let isOther): if isOther { read() }
    case .taken(let before):
      show()
      guard let part = told.part(new.id) else { return }
      // Next can report a new title with the old volume after the refusal. Keep both.
      if notes[new.id]?.media == .refusedVolume { return }
      // The lower volume can arrive after the answer saying that play failed.
      let lowered =
        notes[new.id]?.media == .failed
        && (part.volume ?? .max) < (before.volume ?? .min)
        && part.sound["play"] == before.sound["play"]
      let changed = part.state.map(\.value) != before.state.map(\.value)
      // That it plays now is what was asked for, and what else came of that is still to be read.
      let isExpected = lowered || notes[new.id]?.media == .done
      if part.reach != before.reach || (changed && !isExpected) {
        say(nil, of: new.id)
      }
      if let was = before.asked, part.asked == nil, asked[new.id]?.isSent != false {
        ended(part, was)
      }
      settle(part)
    }
  }

  /// Draws what is known now, as sure as it is.
  private func show() {
    for (id, setting) in refusedVolumes where told.assumed[id] != setting {
      refusedVolumes[id] = nil
    }
    let shown = told.shown(isLong: isStale)
    if shown != view { view = shown }
    let underWay = told.underWay(isLong: isStale)
    if underWay != assumed { assumed = underWay }
    if told.asOf != asOf { asOf = told.asOf }
    if told.isWhole == isOld { isOld = !told.isWhole }
  }

  private func confirms(_ part: HousePart, _ setting: HouseSetting) -> Bool {
    guard part.has(setting) else { return false }
    guard setting.ability == .media else { return true }
    if told.assumed[part.id]?.ability == .media { return false }
    // A changed volume can be rounded by one step. The original level can also be a rollback.
    guard let target = setting.value.fields["volume"]?.whole else { return true }
    return part.volume == target || part.volume != asked[part.id]?.volumeBefore
  }

  /// The device has said what was asked of it.
  private func settle(_ part: HousePart) {
    guard part.answers, let setting = asked[part.id]?.setting, confirms(part, setting) else {
      return
    }
    end(part.id)
  }

  /// The server asks it nothing any more: it is there, it is stuck, or it ended without a word, and that is said.
  private func ended(_ part: HousePart, _ setting: HouseSetting) {
    let confirmed = confirms(part, setting)
    end(part.id)
    guard part.answers, !confirmed, part.told(.lock)?.word != "jammed" else { return }
    say(.didNotConfirm, of: part.id)
  }

  // MARK: Acting

  /// There is a way to the server, or one that broke a moment ago and is being made again.
  private var canAct: Bool { host.link.isLive || (host.link == .connecting && !isStale) }

  /// `card` names the card that the touched tile is on.
  public func open(_ id: PartId, on card: String? = nil) { (opened, openedOn) = (id, card) }

  /// A tap on a tile. It switches what can be switched, and opens the thing where a tap must not act or nobody knows
  /// how it is.
  public func tap(_ id: PartId) {
    // Its last word, also when that is not of now: what is asked for is always a value.
    guard let part = told.part(id) else { return }
    if part.isGuarded {
      open(id)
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

  /// An explicit target works without trusting the last reading of a thermostat.
  func temperaturesWhileAway(_ part: HousePart) -> [Int] {
    guard canAct, !part.answers, let home = part.home, part.kind == .thermostat,
      part.moves(.target),
      elsewhere.contains(where: { $0.id == home && $0.place == .away })
    else { return [] }
    return Array(stride(from: part.targets.lowerBound, through: part.targets.upperBound, by: 5))
  }

  /// Asks for one value. The tile shows at once that it is on its way.
  public func act(_ id: PartId, _ setting: HouseSetting) {
    guard canAct else { return say(.notSent, of: id) }
    let ask = begin(id, setting)
    Task {
      do {
        let answer = try await host.act(id, setting)
        finish(id, ask, answer.outcomes.first { $0.part == id }, words: answer.words)
      } catch {
        stop(id, ask, Self.note(on: error))
      }
    }
  }

  /// From now on it is on its way.
  private func begin(_ id: PartId, _ setting: HouseSetting) -> Asked {
    count += 1
    let volumeBefore = setting.ability == .media ? told.part(id)?.volume : nil
    let ask = Asked(id: count, setting: setting, volumeBefore: volumeBefore)
    say(nil, of: id)
    asked[id] = ask
    end(id, ask, after: Self.answerEnd, note: .noWord)
    return ask
  }

  private static func note(on error: any Error) -> Note? {
    switch error {
    case HouseError.notSent: .notSent
    case HouseError.refused(.houseNoAnswer): .didNotAnswer(nil)
    case HouseError.refused(.houseTooLate), HouseError.refused(.approvalExpired):
      .refused(HouseWords.tooLate)
    case HouseError.refused: .refused(nil)
    // The owner has thought better of it.
    case WorkspaceError.notSigned: nil
    case is WorkspaceError: .refused(HouseWords.cannotSign)
    default: .noWord
    }
  }

  /// "Unlock": the face is asked at once, and nothing leaves this device before it was there. The tile says that it unlocks
  /// from then on, and that it is unlocked when the lock says so.
  func open(_ part: HousePart, _ opener: HousePart.Act) {
    let id = part.id
    guard signing == nil else { return }
    guard canAct else { return say(.notSent, of: id) }
    // This asks for a card on return. Only the tap on that card signs an opening.
    if part.waitsForMac { return act(id, opener.setting) }
    guard host.canApprove else { return say(.refused(HouseWords.cannotSign), of: id) }
    say(nil, of: id)
    signing = id
    Task {
      do {
        let answer = try await host.open(
          id, named: part.name, opener.setting, reason: "\(opener.words) \(part.name)", card: nil
        ) { [self] in
          signing = nil
          _ = begin(id, opener.setting)
        }
        guard let ask = asked[id], ask.setting == opener.setting else { return }
        finish(id, ask, answer.outcomes.first { $0.part == id }, words: answer.words)
      } catch {
        signing = nil
        let note = Self.note(on: error)
        guard let ask = asked[id], ask.setting == opener.setting else { return say(note, of: id) }
        stop(id, ask, note)
      }
    }
  }

  /// "Yes, this is home": the face is asked at once, and the house begins there when the server has taken it.
  func saysHome(_ network: HouseNetwork) {
    guard host.canApprove else {
      homeProblem = HouseWords.cannotSign
      return
    }
    says { [host] in try await host.isHome(network, reason: HomeWords.reason) }
  }
  /// It gives nothing, so it is a tap.
  func saysNoHome(_ network: HouseNetwork) {
    says { [host] in try await host.isNoHome(network) }
  }
  var homeMark: String? { canAct && !isStale ? view?.homeMark : nil }

  func forgetHome(_ mark: String) {
    says { [host] in try await host.forgetHome(mark) }
  }

  private func says(_ word: @escaping @MainActor () async throws -> Void) {
    guard !isSayingHome else { return }
    homeProblem = nil
    guard canAct else {
      homeProblem = HomeWords.problem(HouseError.notSent)
      return
    }
    isSayingHome = true
    Task {
      do { try await word() } catch { homeProblem = HomeWords.problem(error) }
      isSayingHome = false
      // Also when it was refused: the server may stand in another network by now.
      read()
    }
  }

  /// What bots and routines may do with a thing that only the owner opens. Less than before is a tap, and more is signed.
  func choose(_ part: HousePart, _ choice: HousePart.Choice) {
    guard choice != part.choice else { return }
    switch choice {
    case .never: change(part.id, ["choice": .string("never")])
    case .ask where part.choice == .always: change(part.id, ["choice": .string("ask")])
    case .always, .ask:
      sign(
        OwnerHouseChoice(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: part.id, name: part.name,
          choice: choice == .always ? .always : .ask))
    case .unknown: return
    }
  }

  /// Between which targets anybody sets a heating. Narrower is a tap, and wider is signed.
  func keep(_ part: HousePart, between limits: ClosedRange<Int>) {
    let now = part.targets
    guard limits != now else { return }
    if limits.lowerBound >= now.lowerBound, limits.upperBound <= now.upperBound {
      change(
        part.id,
        [
          "limits": .object([
            "min": .integer(Int64(limits.lowerBound)), "max": .integer(Int64(limits.upperBound)),
          ])
        ])
    } else {
      sign(
        OwnerHouseChoice(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: part.id, name: part.name,
          min: limits.lowerBound, max: limits.upperBound))
    }
  }

  private func sign(_ choice: OwnerHouseChoice) {
    guard canAct else { return say(.notSent, of: choice.part) }
    signs?(.houseChoice(choice))
  }

  private func finish(
    _ id: PartId, _ ask: Asked, _ outcome: HouseActOutcome?, words: String?
  ) {
    let words = outcome?.words ?? words
    guard asked[id] == ask else {
      // The speaker can say that it plays before the answer is here. What else came of it is said all the same.
      if isFollowed, asked[id] == nil, outcome?.result == .confirmed, let words, !words.isEmpty {
        say(.done(words), of: id, media: .done)
      }
      return
    }
    switch outcome?.result.rawValue {
    case "confirmed":
      end(id)
      told.confirm(ask.setting, of: id, at: outcome?.at ?? asOf)
      if let words, !words.isEmpty { say(.done(words), of: id, media: .done) }
      show()
    case "sent":
      // It moves, and the stream tells when it is there. That word can be here already, before this answer.
      if let at = outcome?.at, told.isOver(id, after: at), let part = told.part(id) {
        return ended(part, ask.setting)
      }
      var ask = ask
      ask.isSent = true
      asked[id] = ask
      end(id, ask, after: Self.moveEnd, note: .didNotConfirm)
    // A speaker can have turned down the volume without starting to play.
    case "failed" where ask.setting.ability == .media && words?.isEmpty == false:
      end(id)
      say(.refused(words), of: id, media: .failed)
    // Of a thing that is stuck its own word says so.
    case "failed": stop(id, ask, nil)
    // Another wish counts, or the order of the taps was lost: either way this one is not dropped without a word.
    case "refused", "replaced": stop(id, ask, .refused(words))
    default: stop(id, ask, .didNotAnswer(words))
    }
  }

  private func stop(_ id: PartId, _ ask: Asked, _ note: Note?) {
    guard asked[id] == ask else { return }
    end(id)
    if case .refused? = note, ask.setting.ability == .media,
      let volume = ask.setting.value.fields["volume"]
    {
      if let setting = told.assumed[id], setting.value.fields["volume"] == volume {
        refusedVolumes[id] = setting
      }
      say(note, of: id, media: .refusedVolume)
    } else {
      say(note, of: id)
    }
  }

  private func say(_ note: Note?, of id: PartId, media: MediaNote? = nil) {
    fading.removeValue(forKey: id)?.cancel()
    notes[id] = note.map { ($0, media) }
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

  /// The volume above which nothing sets a speaker.
  func setLoudest(_ id: PartId, _ volume: Int) {
    change(id, ["loudest": .integer(Int64(volume))])
  }

  private func change(_ id: PartId, _ change: JSONObject) {
    guard canAct else { return say(.notSent, of: id) }
    Task {
      do {
        _ = try await host.change(id, change)
        await readAgain()
      } catch HouseError.notSent {
        say(.notSent, of: id)
      } catch HouseError.noWord {
        say(.noWord, of: id)
      } catch {
        say(.refused(nil), of: id)
      }
    }
  }

  /// "Check again": one question to the device, for what is not known of it.
  public func check(_ id: PartId) async {
    let age = told.age
    if isOld, isLinked { read() }
    do {
      let answer = try await host.check(id)
      let new = answer.part
      say(nil, of: id)
      take(
        HousePartNow(
          id: id, reach: new.reach, since: new.since, state: new.state, asked: new.asked),
        at: answer.asOf, age: age)
    } catch HouseError.notSent {
      say(.notSent, of: id)
    } catch HouseError.noWord {
      say(.noWord, of: id)
    } catch {
      say(.didNotAnswer(nil), of: id)
    }
  }
}

// MARK: Words

extension RoomsModel {
  /// The one sentence above the rooms.
  var sentence: String {
    let canCome = host.link.isLive || host.link == .connecting
    guard let sum else { return canCome ? HouseWords.reconnecting : HouseWords.noWay }
    guard isStale, hasDevices else { return sum.sentence }
    return canCome
      ? HouseWords.reconnecting : "\(HouseWords.noWay) This is how it was \(time.at(asOf))."
  }

  /// The sentence below the name of a house elsewhere. How sure its things are says each of them.
  func sentence(of home: HouseElsewhere) -> String {
    isStale ? "This is how it was \(time.at(asOf))." : sum(of: home)?.sentence ?? home.line
  }

  /// The line of the strip on Home.
  var shortLine: String {
    if !isStale, parts(in: nil).isEmpty, let first = elsewhere.first {
      return sum(of: first)?.short ?? "\(first.name) is out of reach"
    }
    guard isStale else { return sum?.short ?? "" }
    return host.link.isLive || host.link == .connecting ? "Reconnecting" : "No way to the server"
  }

  /// "2 on", or how many things there are where nobody can say what is on. Nil where nothing is on.
  func count(of room: Room) -> String? {
    if room.parts.isEmpty { return "Nothing here yet" }
    if !room.parts.contains(where: \.answers) { return Self.things(room.parts.count) }
    let on = HouseSum.on(room.parts)
    return on == 0 ? nil : "\(on) on"
  }

  static func things(_ count: Int) -> String {
    count == 1 ? "1 thing" : "\(count) things"
  }

  /// At the end of the page: "13 things in 6 rooms".
  var countLine: String {
    let count = view?.parts.count ?? 0
    let rooms = rooms.count { !$0.isLoose && !$0.parts.isEmpty }
    let things = Self.things(count)
    return rooms == 0 ? things : "\(things) in \(rooms == 1 ? "1 room" : "\(rooms) rooms")"
  }

  func look(of part: HousePart) -> TileLook {
    TileLook(
      part, room: roomName(of: part), with: together(with: part).map(shortName),
      doing: doing(part.id), note: notes[part.id]?.note, time: time)
  }

  /// Under the thing that is held: what is on its way or did not happen, and otherwise since when it is as it is.
  func line(of part: HousePart) -> String {
    let look = look(of: part)
    if look.isWaiting || look.isNote || !part.answers { return look.line }
    return HouseWords.since(part, time) ?? look.line
  }

  /// A thing that a card names, as it is now. When it is gone from the house, as the card has it.
  public func look(of named: HouseCardPart) -> TileLook {
    part(named.id).map(look) ?? TileLook(named, time: time)
  }
}

#if DEBUG
  extension RoomsModel {
    /// For pictures: a house that was read a moment ago, or that nobody has heard of for a while.
    func show(_ house: HouseView) { take(house, age: told.age) }
    func grewOld() {
      told.breaks()
      isStale = true
      show()
    }
  }
#endif
