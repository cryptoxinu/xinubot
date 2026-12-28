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

  /// It answers and has no word on how it is.
  private func isBlank(_ part: HousePart) -> Bool {
    part.isBlank && (part.answers || part.reach == .unconfirmed)
  }
  /// Such a lamp, valve or blind. What may stand open is a worry.
  private var blank: [HousePart] { parts.filter { isBlank($0) && !$0.isEntry } }
  /// Whether "nothing is on" can be said: not beside something that can be on and has no word on it.
  private var isCounted: Bool {
    Self.on(parts) > 0 || !parts.contains { isBlank($0) && $0.canBeOn }
  }

  /// Nothing says anything now: what fell silent is the way to all of it. Things that go through the account of their
  /// maker answer where no home was named too, and they are counted as long as they stand alone. One that the server
  /// reaches at home has a link, and beside it the server says no more than that it is on its way (`house-table.json`).
  private var isGone: Bool {
    if parts.contains(where: \.answers) {
      return place != .here
        && parts.contains { $0.link != nil || [.lost, .away].contains($0.reach) }
    }
    return place != .here || parts.contains { ![.noAnswer, .unconfirmed].contains($0.reach) }
  }

  /// At most: how much is on, each worry in its order or the lock that is locked, and how warm it is.
  var sentence: String {
    if parts.isEmpty { return line }
    if place == .away {
      return ([HouseWords.notHome] + stillThere).joined(separator: " ")
    }
    if isGone { return HouseWords.reconnecting }
    let (worries, blank) = (worries, blank)
    var said: [String] = []
    // A door that nobody knows about stands alone: no lamp and no temperature matters beside it.
    let isAlone = [.unsure, .blank].contains(worries.first?.kind)
    if !isAlone, isCounted,
      parts.contains(where: { $0.answers && ($0.isPowered != nil || $0.isPlaying) })
    {
      let on = Self.on(parts)
      said.append(on == 0 ? "Nothing is on." : on == 1 ? "1 thing is on." : "\(on) things are on.")
    }
    said += worries.map(words)
    let locked = locked
    if !locked.isEmpty {
      said.append("\(HouseWords.things(locked)) \(locked.count == 1 ? "is" : "are") locked.")
    }
    if !isAlone, !blank.isEmpty { said.append(HouseWords.doNotSay(blank)) }
    if !isAlone, !silent.isEmpty, !worries.contains(where: { $0.kind == .silent }) {
      said.append(HouseWords.doNotAnswer(silent))
    }
    if !isAlone, silent.isEmpty, blank.isEmpty, worries.count < 2, let inside {
      said.append(inside)
    }
    if said.isEmpty {
      return parts.allSatisfy(\.answers) ? "Everything answers." : HouseWords.reconnecting
    }
    return said.joined(separator: " ")
  }

  private func words(_ worry: Worry) -> String {
    let (parts, isOne) = (worry.parts, worry.parts.count == 1)
    let names = HouseWords.things(parts)
    switch worry.kind {
    case .unsure:
      return isOne && parts[0].kind == .lock && locks.count == 1
        ? "The lock did not confirm. Check the door."
        : "\(names) did not confirm. Check \(isOne ? "it" : "them")."
    case .blank:
      return isOne
        ? "\(names) does not say how it is. Check it."
        : "\(names) do not say how they are. Check them."
    case .silent: return HouseWords.doNotAnswer(silent)
    case .jammed: return "\(names) \(isOne ? "is" : "are") jammed."
    case .open:
      return "\(names) \(isOne ? "is" : "are") \(isOne && parts[0].isMoving ? "moving" : "open")."
    case .unlocked: return "\(names) \(isOne ? "is" : "are") unlocked."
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
    case 1: ["\(HouseWords.called(there[0])) still answers."]
    default: ["\(there.count) things still answer."]
    }
  }

  /// The line of the strip on Home: "5 on · door locked".
  var short: String {
    if place == .away { return "Server not at home" }
    if isGone { return "Reconnecting" }
    let words = isCounted ? ["\(Self.on(parts)) on", door ?? quiet] : [notKnown, door ?? isSilent]
    return words.compactMap(\.self).joined(separator: " · ")
  }

  /// The gravest thing that is to be said of the ways into the house. There is room for one, so what is known to be open
  /// goes before what nobody knows: a lock with an empty battery hides no garage door.
  private var door: String? {
    let worries = worries
    guard let worry = worries.first(where: \.isKnown) ?? worries.first else {
      return locked.isEmpty ? nil : locked.count == 1 ? "door locked" : "doors locked"
    }
    let (first, count) = (worry.parts[0], worry.parts.count)
    let name = HouseWords.called(first)
    let many = "\(count) \(worry.parts.allSatisfy(\.isWay) ? "doors" : "things")"
    return switch worry.kind {
    case .unsure, .blank: first.kind == .lock ? "check the lock" : "check \(name)"
    case .jammed: "door jammed"
    case .silent: count == 1 ? "\(name) is silent" : "\(many) are silent"
    case .open:
      count == 1 ? "\(name) is \(first.isMoving ? "moving" : "open")" : "\(many) are open"
    case .unlocked: "door unlocked"
    }
  }

  private var quiet: String? { isSilent ?? notKnown }
  private var notKnown: String? {
    blank.isEmpty ? nil : blank.count == 1 ? "1 is not known" : "\(blank.count) are not known"
  }
  private var isSilent: String? {
    silent.isEmpty ? nil : silent.count == 1 ? "1 is silent" : "\(silent.count) are silent"
  }
}

// MARK: The ways into the house

extension HouseSum {
  /// Something that is not in order with the ways into the house.
  struct Worry: Equatable {
    enum Kind: Equatable {
      /// It was asked to be locked or closed, and did not confirm.
      case unsure
      /// It says that it does not know how it is, or never said it.
      case blank
      case jammed, silent, open, unlocked
    }
    let kind: Kind
    let parts: [HousePart]
    /// The things have said so themselves.
    var isKnown: Bool { [.jammed, .open, .unlocked].contains(kind) }
  }

  /// What is not in order, the gravest first: a lock that nobody knows about, then what stands open, then what is
  /// unlocked, and then the other ways that nobody knows about. The sentence and the button "Check again" go by this one
  /// order, and so does the line of the server (`sentence.ts`). The strip has room for one: the first that is known.
  var worries: [Worry] {
    let others = parts.filter { $0.kind != .lock }
    let isEntryBlank = { (part: HousePart) in part.isEntry && isBlank(part) }
    let isUnsure = { (part: HousePart) in part.reach == .unconfirmed && !part.isBlank }
    let isSilent = { (part: HousePart) in part.reach == .noAnswer && part.isEntry }
    let isLockBlank = locks.contains(where: isBlank)
    let isLockSilent = locks.contains(where: isSilent)
    let silent = parts.filter(isSilent)
    return [
      Worry(kind: .unsure, parts: (locks + others).filter(isUnsure)),
      Worry(kind: .blank, parts: isLockBlank ? (locks + others).filter(isEntryBlank) : []),
      Worry(
        kind: .jammed, parts: locks.filter { $0.answers && $0.told(.lock)?.word == "jammed" }),
      Worry(kind: .silent, parts: isLockSilent ? silent : []),
      Worry(kind: .open, parts: others.filter { $0.answers && $0.isOpen }),
      Worry(
        kind: .unlocked, parts: locks.filter { $0.answers && $0.told(.lock)?.word == "unlocked" }),
      Worry(kind: .blank, parts: isLockBlank ? [] : others.filter(isEntryBlank)),
      Worry(kind: .silent, parts: isLockSilent ? [] : silent),
    ].filter { !$0.parts.isEmpty }
  }

  private var locks: [HousePart] { parts.filter { $0.kind == .lock } }

  /// "Locked" is said of locks that say that word themselves, while every way into the house is known and shut.
  private var locked: [HousePart] {
    let isShut =
      locks.allSatisfy { $0.told(.lock)?.word == "locked" }
      && parts.allSatisfy { !$0.isEntry || $0.answers }
    return isShut && worries.isEmpty ? locks : []
  }

  /// What nobody knows about and somebody should look at.
  var unknown: [HousePart] {
    worries.filter { [.unsure, .blank].contains($0.kind) }.flatMap(\.parts)
  }
}
