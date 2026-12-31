import Foundation
import XinuCompat
import XinuProtocol

/// What the house says of itself in words. Every one of them is made here, from what the parts have told.
enum HouseWords {
  static let notHome = "The server is not at home."
  static let reconnecting = "Reconnecting to the house"
  static let noWay = "No way to the server."
  static let tooLate = "Not sent: it was too late."
  /// Under a thing that a program of a bot reaches (rule 93).
  static let slower = "Slower route: a connector that a bot wrote. It takes up to five seconds."
  static let cannotSign = "This device cannot sign. Do it on another one."

  static func degrees(_ tenths: Int) -> String {
    tenths % 10 == 0
      ? "\(tenths / 10)°" : "\(tenths < 0 ? "-" : "")\(abs(tenths) / 10).\(abs(tenths) % 10)°"
  }

  // MARK: What a thing is

  /// One line, the shortest that is true: "On · 62%", "Locked", "21.5° · set to 21°".
  /// `with`: what the speakers are called that play the same.
  static func state(_ part: HousePart, with others: [String] = []) -> String {
    var words = facts(part, with: others)
    if part.leaveAlone { words = [words.first, "leave alone"].compactMap(\.self) }
    if part.untried == true { words = [words.first, "try it"].compactMap(\.self) }
    if part.limits.unsaid == true {
      words = [words.first, "say what it moves"].compactMap(\.self)
    }
    return words.isEmpty ? "Not known yet" : words.joined(separator: " · ")
  }

  /// What it was when it was last heard: only what can be so at one moment. "Set to" and "leave alone" cannot.
  static func was(_ part: HousePart) -> String? {
    let words = part.temperature != nil ? Array(facts(part).prefix(1)) : facts(part)
    let state = words.joined(separator: " · ")
    return words.isEmpty ? nil : "Was \(state.prefix(1).lowercased())\(state.dropFirst())"
  }

  /// Without `others` only what a speaker does is said, and not what plays.
  private static func facts(_ part: HousePart, with others: [String]? = nil) -> [String] {
    if let camera = part.look { return [camera.picture ? "Picture on" : "Picture off"] }
    if part.isBlank { return [] }
    if let lock = part.told(.lock)?.word { return [capital(lock)] }
    if let position = part.position { return [part.isMoving ? "Moving" : open(position)] }
    if let target = part.target { return heating(part, target) }
    if let isPowered = part.isPowered {
      return [isPowered ? "On" : "Off"] + (isPowered ? more(part) : [])
    }
    if let mode = part.told(.mode)?.word { return [capital(mode)] }
    if let play = part.sound["play"]?.word {
      return others.map { music(part, play, $0) } ?? [capital(play)]
    }
    if part.isSpeaker, let volume = part.volume {
      let level = "Volume \(Percent.words(volume))"
      return part.sound["muted"]?.isTrue == true ? [level, "muted"] : [level]
    }
    if let vacuum = part.told(.vacuum)?.word { return [capital(vacuum)] }
    return readings(part)
  }

  /// "“Blue in Green” · with Bedroom". A title comes from outside, so it stands in quotation marks.
  private static func music(_ part: HousePart, _ play: String, _ others: [String]) -> [String] {
    let what = play == "playing" ? title(of: part) ?? (part.isRadio ? "Radio" : nil) : nil
    return [what ?? capital(play)] + (part.sound["muted"]?.isTrue == true ? ["muted"] : [])
      + (others.isEmpty
        ? [] : ["with \(others.count > 2 ? "\(others.count) others" : list(others))"])
  }

  static func title(of part: HousePart) -> String? {
    part.sound["title"]?.word.flatMap { $0.isEmpty ? nil : "“\($0)”" }
  }

  private static func heating(_ part: HousePart, _ target: Int) -> [String] {
    if part.told(.mode)?.word == "off" || part.isPowered == false {
      return ["Off"] + (part.temperature.map { [degrees($0)] } ?? [])
    }
    guard let now = part.temperature else { return ["Set to \(degrees(target))"] }
    return [degrees(now), "set to \(degrees(target))"]
  }

  /// What is said beside "On", at most one thing.
  private static func more(_ part: HousePart) -> [String] {
    if let level = part.level { return [Percent.words(level)] }
    if let volume = part.volume { return [Percent.words(volume)] }
    if let watts = part.told(.energy)?.fields["watts"]?.whole { return ["\(watts) W"] }
    return []
  }

  static func open(_ position: Int) -> String {
    position == 0 ? "Closed" : position == 100 ? "Open" : "\(Percent.words(position)) open"
  }

  /// What a sensor tells, the urgent first and two at most.
  private static func readings(_ part: HousePart) -> [String] {
    let told = part.told(.sensor)?.fields ?? [:]
    var words: [String] = []
    for (name, yes, no) in [
      ("smoke", "Smoke", "No smoke"), ("gas", "Gas", "No gas"), ("leak", "Leak", "Dry"),
      ("contact", "Closed", "Open"), ("motion", "Motion", "No motion"),
    ] {
      if let isTrue = told[name]?.isTrue { words.append(isTrue ? yes : no) }
    }
    if let temperature = told["temperature"]?.whole { words.append(degrees(temperature)) }
    if let humidity = told["humidity"]?.whole { words.append("\(Percent.words(humidity)) humid") }
    if let light = told["light"]?.whole { words.append("\(light) lx") }
    if words.isEmpty, told["press"]?.word != nil { words.append("Pressed") }
    return Array(words.prefix(2))
  }

  fileprivate static func capital(_ word: String) -> String {
    word.prefix(1).uppercased() + word.dropFirst()
  }

  // MARK: What is asked of a thing

  /// It is on its way and not so yet, and the words say no more than that.
  static func doing(_ setting: HouseSetting) -> String {
    let (value, fields) = (setting.value, setting.value.fields)
    switch setting.ability {
    case .power: return value.word == "on" ? "Turning on" : "Turning off"
    case .level: return "To \(Percent.words(value.whole ?? 0))"
    case .colour, .white: return "Changing its colour"
    case .target: return "To \(degrees(value.whole ?? 0))"
    case .mode: return "To \(value.word ?? "")"
    case .lock: return value.word == "locked" ? "Locking" : "Unlocking"
    case .cover:
      switch value.whole ?? fields["position"]?.whole {
      case nil: return "Stopping"
      case 0: return "Closing"
      case 100: return "Opening"
      case let position?: return "To \(Percent.words(position)) open"
      }
    case .media: return sounding(value.word ?? fields["play"]?.word, fields)
    case .vacuum:
      return value.word == "cleaning"
        ? "Starting" : value.word == "docked" ? "Going back" : "Pausing"
    default: return "Asked"
    }
  }

  private static func sounding(_ word: String?, _ fields: JSONObject) -> String {
    switch word {
    case "playing": return "Starting"
    case "paused": return "Pausing"
    case "next": return "Next title"
    case "radio": return "Starting the radio"
    case "alone": return "Leaving the others"
    default: break
    }
    if let step = fields["step"]?.whole { return step > 0 ? "Louder" : "Quieter" }
    if let volume = fields["volume"]?.whole { return "Volume to \(Percent.words(volume))" }
    guard let with = fields["with"] else { return "On its way" }
    return with.words?.isEmpty == true ? "Leaving the others" : "Joining"
  }

  /// The words of a button that does it: "Turn on", "Pause".
  static func act(_ setting: HouseSetting) -> String? {
    switch (setting.ability, setting.value.word) {
    case (.power, "on"): "Turn on"
    case (.power, "off"): "Turn off"
    case (.media, "playing"): "Play"
    case (.media, "paused"): "Pause"
    case (.media, "next"): "Next"
    case (.media, "radio"): "Radio"
    case (.vacuum, "cleaning"): "Start"
    case (.vacuum, "docked"): "Send it back"
    default: nil
    }
  }

  /// What the owner allows with one of the three answers, in the words of this thing.
  static func means(_ choice: HousePart.Choice, _ part: HousePart) -> String {
    let does =
      switch part.kind {
      case .lock: "unlock it"
      case .garage, .gate, .valve: "open it"
      case .alarm: "disarm it"
      default: "turn it on"
      }
    return switch choice {
    case .always: "A bot can \(does) when you ask for it, and a routine when you arrive."
    case .never:
      "No bot and no routine can \(does) by itself. When you ask for it, you sign that one time."
    case .ask, .unknown: "A bot that is asked to \(does) shows you a card, and you sign it."
    }
  }

  /// "On since 18:42", for what turns from one word to another. What is only measured has no such moment.
  static func since(_ part: HousePart, _ time: HouseTime) -> String? {
    for ability in [HouseAbility.lock, .cover, .target, .power, .mode, .media, .vacuum] {
      guard let state = part.state.first(where: { $0.ability == ability }),
        state.value.isKnown(as: ability)
      else { continue }
      let words = time.words(state.at)
      switch ability {
      case .target: return "Set to \(degrees(state.value.whole ?? 0)) \(time.at(state.at))"
      case .cover:
        // Nobody calls a door closed whose position is not known.
        return part.isMoving ? nil : part.position.map { "\(open($0)) since \(words)" }
      case .media:
        // Its word is a new one with every title, so that moment says nothing of how long it plays.
        let play = state.value.fields["play"]?.word.map(capital)
        return part.isSpeaker ? play : play.map { "\($0) since \(words)" }
      default: return state.value.word.map { "\(capital($0)) since \(words)" }
      }
    }
    return nil
  }

  // MARK: The house in one sentence

  /// A name that a device gave itself is its own word, and stands in quotation marks in a sentence of ours.
  static func called(_ part: HousePart) -> String {
    part.nameBy == .device ? DeviceName.quoted(part.name) : part.name
  }

  /// "One", "One and Two", "One, Two and Three".
  static func list(_ names: [String]) -> String {
    names.count < 2
      ? names.joined() : "\(names.dropLast().joined(separator: ", ")) and \(names[names.count - 1])"
  }

  /// "The front door and the back door", three of them at most by name.
  static func things(_ parts: [HousePart]) -> String {
    let names = parts.prefix(named).map(thing)
    let more = parts.count - named
    return list(
      names.prefix(1)
        + names.dropFirst().map { $0.hasPrefix("The ") ? "the \($0.dropFirst(4))" : $0 }
        + (more > 0 ? ["\(more) more"] : []))
  }
  private static let named = 3

  /// Each way that is silent by its name, and the rest by their number.
  static func doNotAnswer(_ silent: [HousePart]) -> String {
    if silent.count == 1 { return "\(called(silent[0])) does not answer." }
    let ways = silent.filter(\.isWatched).prefix(named)
    if ways.isEmpty { return "\(silent.count) things do not answer." }
    let more = silent.count - ways.count
    let rest = more == 0 ? [] : [more == 1 ? "1 other thing" : "\(more) other things"]
    return "\(list(ways.map(called) + rest)) do not answer."
  }

  /// Things that have no word on how they are and that nobody has to look at for it.
  static func doNotSay(_ blank: [HousePart]) -> String {
    blank.count == 1
      ? "\(called(blank[0])) does not say how it is."
      : "\(blank.count) things do not say how they are."
  }

  /// "The front door" for a lock or a gate, whose name is a thing. A name of the owner's own stays as it is.
  static func thing(_ part: HousePart) -> String {
    if part.nameBy == .device { return called(part) }
    let isThing =
      [.lock, .garage, .gate].contains(part.kind)
      && part.name.wholeMatch(of: /[A-Z][a-z]+( [a-z]+)*/) != nil
    return isThing ? "The \(part.name.prefix(1).lowercased())\(part.name.dropFirst())" : part.name
  }
}

extension HouseWords {
  /// What a thing was when a card was written: "Was locked at 19:02", or what it was asked for.
  static func was(_ part: HouseCardPart, _ time: HouseTime) -> String? {
    guard let state = part.state, state.value.isKnown(as: state.ability) else { return nil }
    if part.source == .assumed { return doing(state) }
    let words = done(state)
    return part.at.map { "Was \(words.prefix(1).lowercased())\(words.dropFirst()) \(time.at($0))" }
      ?? words
  }

  /// What a card says was done to a thing.
  static func done(_ setting: HouseSetting) -> String {
    let value = setting.asTold(before: nil)
    switch setting.ability {
    case .power: return value.word == "on" ? "On" : "Off"
    case .level: return Percent.words(value.whole ?? 0)
    case .target: return "Set to \(degrees(value.whole ?? 0))"
    case .cover:
      if value.fields["moving"]?.isTrue == true { return "Moving" }
      return value.fields["position"]?.whole.map(open) ?? "Stopped"
    case .colour, .white: return "New colour"
    case .media: return sounded(setting.value.word, value.fields)
    default: return value.word.map(capital) ?? ""
    }
  }
}

extension HouseWords {
  private static func sounded(_ word: String?, _ fields: JSONObject) -> String {
    if word == "next" { return "Next title" }
    if word == "radio" { return "Radio" }
    if let play = fields["play"]?.word { return capital(play) }
    if let volume = fields["volume"]?.whole { return "Volume \(Percent.words(volume))" }
    guard let with = fields["with"]?.words else { return "New volume" }
    return with.isEmpty ? "On its own" : "With others"
  }
}

extension HouseAsk {
  /// What its button does, in the words of its question: "Turn off". Nil for more than one thing, or one without a verb.
  public var verb: String? {
    guard steps == nil, set.count == 1, let only = set.first else { return nil }
    return HouseWords.act(only)
  }
}

/// The two answers to a card that asks for the owner's signature.
public enum HouseSigned {
  public static func degrees(_ tenths: Int) -> String { HouseWords.degrees(tenths) }

  /// "Keep locked" and "Unlock", "Leave it" and "Set 28°".
  public static func words(_ kind: HouseKind, _ setting: HouseSetting) -> (
    stay: String, does: String
  ) {
    switch (setting.ability, kind) {
    case (.lock, _): ("Keep locked", "Unlock")
    case (_, .alarm): ("Keep armed", "Disarm")
    case (.cover, _), (.power, .valve): ("Keep closed", "Open")
    case (.power, _): ("Keep off", "Turn on")
    default:
      if setting.ability == .target, case .integer(let degrees) = setting.value {
        ("Leave it", "Set \(HouseWords.degrees(Int(degrees)))")
      } else {
        ("Leave it", "Set")
      }
    }
  }
}

extension HouseUndo {
  /// What "Undo" goes back to, where the owner cannot have seen it: a thing that does not tell by itself was read long
  /// before the act. "Undo goes back to what was last heard: Big lamp off, at 14:02." Nil when all of it was known.
  public func old(of parts: [HouseCardPart], time: HouseTime = HouseTime(now: .now)) -> String? {
    let old = Dictionary(grouping: before.filter { $0.at != nil }, by: \.part)
    guard !old.isEmpty else { return nil }
    let lead = "Undo goes back to what was last heard"
    let named = parts.compactMap { part in old[part.id].flatMap(Self.word).map { (part, $0) } }
    guard named.count == old.count, named.count <= 3 else {
      return "\(lead) of \(old.count == 1 ? "1 thing" : "\(old.count) things")."
    }
    let words = named.map { part, word in
      "\(part.name) \(HouseWords.done(word.setting).lowercased()), \(time.at(word.at))"
    }
    return "\(lead): \(words.joined(separator: "; "))."
  }

  /// One word for a thing: that it was off, or else how much of it was on.
  private static func word(_ all: [HouseBefore]) -> (setting: HouseSetting, at: Millis)? {
    let word =
      all.first { $0.ability == .power && $0.value.word == "off" }
      ?? all.first { $0.ability == .level } ?? all.first { $0.ability != .power } ?? all.first
    return word.flatMap { word in
      word.at.map { (HouseSetting(ability: word.ability, value: word.value), $0) }
    }
  }
}

// MARK: What is heard at home

extension HouseWords {
  /// "plug", "light": the kind in a sentence.
  static func kind(_ kind: HouseKind) -> String {
    switch kind {
    case .garage: "garage door"
    case .vacuum: "robot vacuum"
    case .other, .unknown: "thing"
    default: kind.rawValue
    }
  }

  /// What a thing of this kind is often called.
  static func names(_ kind: HouseKind) -> [String] {
    switch kind {
    case .light: ["Lamp", "Ceiling light", "Reading lamp"]
    case .plug, .switch: ["Lamp", "Fan", "Coffee machine"]
    case .lock: ["Front door", "Back door"]
    case .thermostat: ["Heating"]
    default: []
    }
  }

  /// What a device calls itself is its own word, so it stands in quotation marks.
  static func ownWords(_ thing: HouseCandidate) -> String {
    let how = thing.sign.hasPrefix("matter") ? "speaks Matter" : nil
    if thing.shown.isEmpty { return how.map { "It \($0)." } ?? "It has not said what it is." }
    return "It calls itself \(DeviceName.quoted(thing.shown))" + (how.map { " and \($0)." } ?? ".")
  }

  /// Of several that are added with one yes, by their own names.
  static func ownWords(_ things: [HouseCandidate]) -> String {
    if things.count == 1 { return ownWords(things[0]) }
    let names = things.map(\.shown).filter { !$0.isEmpty }.map(DeviceName.quoted)
    return names.isEmpty ? "They have not said where they are." : "\(list(names))."
  }

  static func isHere(_ things: [HouseCandidate]) -> String {
    let what = things.first?.kind.map(kind)
    if things.count > 1 { return "\(things.count) new \(what ?? "thing")s are here. Add them?" }
    return what.map { "A new \($0) is here. Add it?" } ?? "Something new is here. Add it?"
  }

  static func title(_ thing: HouseCandidate) -> String {
    thing.kind.map { capital(kind($0)) } ?? thing.maker ?? "Something at home"
  }
}
