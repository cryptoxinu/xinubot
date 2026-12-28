import XinuProtocol

/// What the house has said, in the house's own order. Every reading, every word of the stream and every answer comes in
/// here, and nothing else says what a thing is (R-537).
///
/// Each word has the time of the server on it. A word replaces another only when it is not older, whenever it arrives.
/// After a break of the link nothing is of now until the house has said so again. It is `lost` then, as the server calls
/// it when its own way to the things is gone.
struct HouseTold {
  /// The house as the devices told it. What is only assumed stands in `assumed`.
  private(set) var view: HouseView?
  /// What another device, a routine or a bot asked for.
  private(set) var assumed: [PartId: HouseSetting] = [:]
  /// When the server last said how things are.
  private(set) var asOf: Millis = 0
  /// All of the house was read since the link was made.
  private(set) var isWhole = false

  /// The time of the newest word on each part.
  private var times: [PartId: Millis] = [:]
  /// The parts that have said something since the link was made.
  private var fresh: Set<PartId> = []
  /// Counts the breaks. An answer to a question from before one says nothing about now.
  private(set) var age = 0
  /// What came while a reading was on its way, which may be older than this. A word keeps the age it came with: the
  /// link can break before the reading is back.
  private var during: [(now: HousePartNow, at: Millis?, age: Int)]?

  /// What was there before a word was taken, or nil when it changed nothing because a newer one is known.
  enum Taken {
    case taken(before: HousePart)
    case older(isOther: Bool)
    case unknownPart
  }

  // MARK: How sure it is

  func isOfNow(_ id: PartId) -> Bool { isWhole || fresh.contains(id) }

  /// The link broke, or there is a new one.
  mutating func breaks() {
    age += 1
    (isWhole, fresh) = (false, [])
  }

  /// The house should have answered by now, so what it said before is not sure any more.
  mutating func doubts() { (isWhole, fresh) = (false, []) }

  /// The house as it may be shown. Everything reads this one. Of what is not of now the last word is told with its
  /// time: at once for a door, and for the rest when the break is longer than a moment (`isLong`).
  func shown(isLong: Bool) -> HouseView? {
    guard var shown = view, !isWhole else { return view }
    for index in shown.parts.indices {
      let part = shown.parts[index]
      guard part.answers, isLong || part.isWatched, !isOfNow(part.id) else { continue }
      shown.parts[index].reach = .lost
      shown.parts[index].since = times[part.id] ?? part.since
    }
    return shown
  }

  /// What others asked for, as it may be shown. Of a part that is not of now nobody knows whether it is still on its
  /// way, so it goes when the word of the part does.
  func underWay(isLong: Bool) -> [PartId: HouseSetting] {
    assumed.filter { id, _ in
      isOfNow(id) || !(isLong || part(id)?.isWatched == true)
    }
  }

  func part(_ id: PartId) -> HousePart? { view?.parts.first { $0.id == id } }
  private func index(_ id: PartId) -> Int? { view?.parts.firstIndex { $0.id == id } }

  // MARK: Taking in

  /// A reading leaves now. What comes until it is back is held against it.
  mutating func asks() { during = [] }
  mutating func gaveUp() { during = nil }

  /// The whole house, in the place of what was known. It was asked for after everything that is known, but for what came
  /// `during`. `age` is that of the question.
  mutating func take(_ new: HouseView, age: Int) {
    var new = new
    var assumed: [PartId: HouseSetting] = [:]
    for index in new.parts.indices {
      let part = new.parts[index]
      let (told, setting) = Self.split(part.state, before: self.part(part.id)?.state ?? [])
      new.parts[index].state = told
      assumed[part.id] = part.asked ?? setting
    }
    (view, self.assumed) = (new, assumed)
    asOf = new.asOf
    times = Dictionary(new.parts.map { ($0.id, new.asOf) }) { $1 }
    if age == self.age { isWhole = true }
    let since = during ?? []
    during = nil
    for word in since where word.at ?? .max >= new.asOf {
      _ = take(word.now, at: word.at, age: word.age)
    }
  }

  /// What one part is now, by the stream or by an answer. `age` is that of the question, when there was one.
  mutating func take(_ new: HousePartNow, at: Millis?, age: Int? = nil) -> Taken {
    let age = age ?? self.age
    during?.append((new, at, age))
    guard let index = index(new.id), let before = part(new.id) else { return .unknownPart }
    let (told, setting) = Self.split(new.state, before: before.state)
    if let at, at < times[new.id] ?? .min {
      return .older(
        isOther: told.map(\.value) != before.state.map(\.value) || new.reach != before.reach
          || new.asked != before.asked)
    }
    if let at { times[new.id] = at }
    asOf = max(asOf, at ?? asOf)
    if age == self.age { fresh.insert(new.id) }
    assumed[new.id] = new.asked ?? setting
    view?.parts[index].state = told
    view?.parts[index].asked = new.asked
    view?.parts[index].reach = new.reach
    view?.parts[index].since = new.since
    return .taken(before: before)
  }

  /// The device has confirmed what was asked of it. Its own word may come a moment later over the stream, and if it was
  /// there first, this one is the older.
  mutating func confirm(_ setting: HouseSetting, of id: PartId, at: Millis) {
    guard let index = index(id), at > times[id] ?? .min else { return }
    times[id] = at
    asOf = max(asOf, at)
    var state = view?.parts[index].state ?? []
    let before = state.first { $0.ability == setting.ability }
    state.removeAll { $0.ability == setting.ability }
    state.append(
      HouseState(
        ability: setting.ability, value: setting.asTold(before: before?.value), at: at,
        source: .set))
    view?.parts[index].state = state
  }

  /// Whether the house has said something of the part after this moment, and asks nothing of it any more.
  func isOver(_ id: PartId, after at: Millis) -> Bool {
    at < times[id] ?? .min && assumed[id] == nil
  }

  /// Takes apart what a device told and what is only assumed. In the place of an assumed value stays the last one that
  /// was told, so that nothing is lost when the act fails.
  private static func split(
    _ states: [HouseState], before: [HouseState]
  ) -> (told: [HouseState], assumed: HouseSetting?) {
    var setting: HouseSetting?
    let told = states.compactMap { state -> HouseState? in
      guard state.source == .assumed else { return state }
      let was = before.first { $0.ability == state.ability }
      setting = HouseSetting(
        ability: state.ability,
        value: state.ability == .media ? state.value.changed(from: was?.value) : state.value)
      return was
    }
    return (told, setting)
  }
}

extension JSONValue {
  /// Of all that a speaker tells only what is another now: that is what was asked of it.
  fileprivate func changed(from before: JSONValue?) -> JSONValue {
    guard let before else { return self }
    return .object(fields.filter { before.fields[$0.key] != $0.value })
  }
}
