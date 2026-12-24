import XinuProtocol

/// The house in numbers and in one sentence. The page, its rooms, the strip on Home and a widget all read it here, so
/// no two of them can say another number.
struct HouseSum: Equatable {
  let parts: [HousePart]
  let place: HouseView.Place
  /// What the server says when there is nothing to sum up.
  let line: String

  /// A thing whose last word is old is not counted as on: nobody knows.
  static func isOn(_ part: HousePart) -> Bool { part.answers && part.isPowered == true }

  static func on(_ parts: [HousePart]) -> Int { parts.count(where: isOn) }

  private var silent: [HousePart] { parts.filter { $0.reach == .noAnswer } }
  var unconfirmed: HousePart? { parts.first { $0.reach == .unconfirmed } }

  /// The lock that matters: one that is stuck, then one that is open, then the first.
  private var lock: HousePart? {
    let locks = parts.filter { $0.answers && $0.told(.lock)?.word != nil }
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
    if let unconfirmed {
      // It stands alone: nothing else at home matters as much as a door that nobody knows about.
      let name = HouseWords.thing(unconfirmed)
      return unconfirmed.kind == .lock && parts.count(where: { $0.kind == .lock }) == 1
        ? "The lock did not confirm. Check the door." : "\(name) did not confirm. Check it."
    }
    var said: [String] = []
    if parts.contains(where: { $0.answers && $0.isPowered != nil }) {
      let on = Self.on(parts)
      said.append(on == 0 ? "Nothing is on." : on == 1 ? "1 thing is on." : "\(on) things are on.")
    }
    if let lock, let word = lock.told(.lock)?.word {
      said.append("\(HouseWords.thing(lock)) is \(word).")
    }
    if let trouble { said.append(trouble) } else if let inside { said.append(inside) }
    return said.isEmpty ? "Everything answers." : said.joined(separator: " ")
  }

  private var trouble: String? {
    switch silent.count {
    case 0: nil
    case 1: "\(silent[0].name) does not answer."
    default: "\(silent.count) things do not answer."
    }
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
    case 1: ["\(there[0].name) still answers."]
    default: ["\(there.count) things still answer."]
    }
  }

  /// The line of the strip on Home: "5 on · door locked".
  var short: String {
    if place == .away { return "Server not at home" }
    if place != .here || parts.allSatisfy({ $0.reach == .away }) { return "Reconnecting" }
    var said = ["\(Self.on(parts)) on"]
    if unconfirmed != nil {
      said.append("check the lock")
    } else if let word = lock?.told(.lock)?.word {
      said.append("door \(word)")
    } else if !silent.isEmpty {
      said.append(silent.count == 1 ? "1 is silent" : "\(silent.count) are silent")
    }
    return said.joined(separator: " · ")
  }
}
