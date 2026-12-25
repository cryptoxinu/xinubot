import XinuProtocol

/// The house in numbers and in one sentence. The page, its rooms, the strip on Home and a widget all read it here, so
/// no two of them can say another number. How sure each part is stands in its reach, and here is no other source for it.
struct HouseSum: Equatable {
  let parts: [HousePart]
  let place: HouseView.Place
  /// What the server says when there is nothing to sum up.
  let line: String

  /// It burns, plays or cleans. A thing whose last word is old is not counted as on: nobody knows.
  static func isOn(_ part: HousePart) -> Bool {
    part.answers && (part.isPowered == true || part.isPlaying)
  }

  static func on(_ parts: [HousePart]) -> Int { parts.count(where: isOn) }

  private var silent: [HousePart] { parts.filter { $0.reach == .noAnswer } }
  private var silentWays: [HousePart] { silent.filter(\.isWay) }
  var unconfirmed: [HousePart] { parts.filter { $0.reach == .unconfirmed } }

  private var locks: [HousePart] { parts.filter { $0.told(.lock)?.word != nil } }
  /// The lock that matters: one that is stuck, then one that is open, then the first.
  private var lock: HousePart? {
    let locks = locks.filter(\.answers)
    return locks.first { $0.told(.lock)?.word == "jammed" }
      ?? locks.first { $0.told(.lock)?.word == "unlocked" } ?? locks.first
  }

  /// At most three parts: how much is on, the lock, and then what is wrong, or how warm it is.
  var sentence: String {
    if parts.isEmpty { return line }
    if place == .away {
      return ([HouseWords.notHome] + stillThere).joined(separator: " ")
    }
    if place != .here || parts.allSatisfy({ $0.reach == .away }) { return HouseWords.reconnecting }
    if !unconfirmed.isEmpty {
      // It stands alone: nothing else at home matters as much as a door that nobody knows about, but for another one.
      return ([didNotConfirm] + (silentWays.isEmpty ? [] : [trouble].compactMap(\.self)))
        .joined(separator: " ")
    }
    var said: [String] = []
    if parts.contains(where: { $0.answers && ($0.isPowered != nil || $0.isPlaying) }) {
      let on = Self.on(parts)
      said.append(on == 0 ? "Nothing is on." : on == 1 ? "1 thing is on." : "\(on) things are on.")
    }
    if let lock, let word = lock.told(.lock)?.word {
      said.append("\(HouseWords.thing(lock)) is \(word).")
    }
    if let trouble { said.append(trouble) } else if let inside { said.append(inside) }
    // Of a moment without a link nothing is said here: each tile says since when it is not known.
    if said.isEmpty { return parts.allSatisfy(\.answers) ? "Everything answers." : line }
    return said.joined(separator: " ")
  }

  private var didNotConfirm: String {
    let names = unconfirmed.map(HouseWords.thing)
    if names.count > 1 { return "\(HouseWords.list(names)) did not confirm. Check them." }
    return unconfirmed[0].kind == .lock && parts.count(where: { $0.kind == .lock }) == 1
      ? "The lock did not confirm. Check the door." : "\(names[0]) did not confirm. Check it."
  }

  /// Each way that is silent by its name, and the rest by their number.
  private var trouble: String? {
    let (all, ways) = (silent, silentWays)
    if all.isEmpty { return nil }
    if all.count == 1 { return "\(HouseWords.called(all[0])) does not answer." }
    if ways.isEmpty { return "\(all.count) things do not answer." }
    let more = all.count - ways.count
    let rest = more == 0 ? [] : [more == 1 ? "1 other thing" : "\(more) other things"]
    let names = ways.map(HouseWords.called) + rest
    return "\(HouseWords.list(names)) \(names.count == 1 ? "does" : "do") not answer."
  }

  private var inside: String? {
    let warm = parts.filter { $0.answers && $0.temperature != nil }
    let rooms = warm.filter { $0.kind == .thermostat }
    let told = (rooms.isEmpty ? Array(warm.prefix(1)) : rooms).compactMap(\.temperature)
    guard let low = told.min(), let high = told.max() else { return nil }
    // One room does not speak for all of them.
    return low == high
      ? "\(HouseWords.degrees(low)) inside."
      : "\(HouseWords.degrees(low)) to \(HouseWords.degrees(high)) inside."
  }

  /// What goes over its maker's own way answers from anywhere.
  private var stillThere: [String] {
    let there = parts.filter(\.answers)
    return switch there.count {
    case 0: []
    case 1: ["\(HouseWords.called(there[0])) still answers."]
    default: ["\(there.count) things still answer."]
    }
  }

  /// The line of the strip on Home: "5 on · door locked".
  var short: String {
    if place == .away { return "Server not at home" }
    if place != .here || parts.allSatisfy({ $0.reach == .away }) { return "Reconnecting" }
    return (["\(Self.on(parts)) on"] + [door ?? quiet].compactMap(\.self)).joined(separator: " · ")
  }

  /// What is to be said of the ways into the house. "Locked" only when every lock says so and no way is silent.
  private var door: String? {
    if let first = unconfirmed.first {
      return first.kind == .lock ? "check the lock" : "check \(first.name)"
    }
    let word = lock?.told(.lock)?.word
    if let word, word != "locked" { return "door \(word)" }
    if silentWays.count == 1 { return "\(silentWays[0].name) is silent" }
    if silentWays.count > 1 { return "\(silentWays.count) doors are silent" }
    guard word != nil, locks.allSatisfy(\.answers) else { return nil }
    return locks.count == 1 ? "door locked" : "doors locked"
  }

  private var quiet: String? {
    silent.isEmpty ? nil : silent.count == 1 ? "1 is silent" : "\(silent.count) are silent"
  }
}
