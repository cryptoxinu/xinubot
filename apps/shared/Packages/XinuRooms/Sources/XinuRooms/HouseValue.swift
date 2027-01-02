import Foundation
import XinuProtocol

/// A value of the house in the form that its ability gives it (contracts, section 7). What has another form is nil.
extension JSONValue {
  var word: String? { if case .string(let word) = self { word } else { nil } }
  var whole: Int? { if case .integer(let whole) = self { Int(whole) } else { nil } }
  var fields: JSONObject { if case .object(let fields) = self { fields } else { [:] } }
  var isTrue: Bool? { if case .bool(let isTrue) = self { isTrue } else { nil } }
  var words: [String]? { if case .array(let all) = self { all.compactMap(\.word) } else { nil } }

  /// Whether this app knows what it says of a thing. Where the words are a closed list, one that a later server adds is as
  /// little known here as no word at all.
  func isKnown(as ability: HouseAbility) -> Bool {
    let words: [String]? =
      switch ability {
      case .power: ["on", "off"]
      case .lock: ["locked", "unlocked", "jammed"]
      case .vacuum: ["docked", "cleaning", "paused", "returning", "stuck"]
      default: nil
      }
    guard let words else { return true }
    return word.map(words.contains) ?? false
  }
}

extension HousePart {
  /// What the part has told, or what is asked of it: the caller hands over the states it means.
  func told(_ ability: HouseAbility) -> JSONValue? {
    state.first { $0.ability == ability && $0.value.isKnown(as: ability) }?.value
  }

  var isPowered: Bool? { told(.power)?.word.map { $0 == "on" } }
  var level: Int? { told(.level)?.whole }
  var target: Int? { told(.target)?.whole }
  var position: Int? { told(.cover)?.fields["position"]?.whole }
  var isMoving: Bool { told(.cover)?.fields["moving"]?.isTrue == true }
  var temperature: Int? { told(.sensor)?.fields["temperature"]?.whole }

  /// Only a person at the door, a signature or a refusal ends what it does.
  var isGuarded: Bool { `class` == .guarded }
  var isPlaying: Bool {
    told(.media)?.fields["play"]?.word == "playing" || told(.vacuum)?.word == "cleaning"
  }

  /// A way into the house. It is called locked or closed by its own word of now alone, and by its name when it is silent.
  var isWay: Bool { [.lock, .garage, .gate].contains(kind) }
  /// Whether the door or the window that a sensor sits on is closed.
  private var contact: Bool? { told(.sensor)?.fields["contact"]?.isTrue }
  /// Something that may stand open: a way, or a sensor on a door or a window. One that says nothing may be such a sensor.
  var isEntry: Bool { isWay || contact != nil || (kind == .sensor && isBlank) }
  /// What somebody goes to bed on: an entry, or an alarm.
  var isWatched: Bool { isEntry || kind == .alarm }
  /// What it is asked about: whether it is on, open or at work. Without a word on this nobody knows how it is, whatever
  /// else it tells. A sensor has none.
  private var lead: HouseAbility? {
    if kind == .lock { return .lock }
    if kind == .alarm, abilities.contains(.mode) { return .mode }
    return [HouseAbility.lock, .cover, .power, .media, .vacuum].first { abilities.contains($0) }
  }
  /// It has no word on how it is: it does not know, or never said it. One without a lead has nothing to say before it
  /// says something, so there the server's word counts.
  var isBlank: Bool {
    switch lead {
    case .cover?: position == nil
    case let lead?: told(lead) == nil
    case nil: reach == .unconfirmed && state.isEmpty
    }
  }
  /// It can be on, by what it can do.
  var canBeOn: Bool {
    [HouseAbility.power, .media, .vacuum].contains { abilities.contains($0) }
  }
  /// Not all the way shut by its own word, or on its way.
  var isOpen: Bool {
    [.garage, .gate].contains(kind)
      ? position.map { $0 > 0 || isMoving } ?? false : contact == false
  }

  /// Whether it has said that what was asked of it is so.
  func has(_ setting: HouseSetting) -> Bool { told(setting.ability).map(setting.isMet) ?? false }

  /// The last answer is as good as a new one: a sensor with a battery sleeps between two of them.
  var answers: Bool { reach == .ok || reach == .sleeping }

  /// An ability that a control moves. Some are only shown, such as the door of a garage while nothing sees who stands in
  /// the way.
  func moves(_ ability: HouseAbility) -> Bool {
    abilities.contains(ability) && limits.tellsOnly?.contains(ability) != true
  }

  /// What a tap asks for: always a value, never "the other one". Nil where a tap opens the thing instead: it is
  /// guarded, it only tells, or nobody knows how it is now.
  var flip: HouseSetting? {
    // Whether a room is heated at all is no matter for a tap.
    guard !isGuarded, kind != .thermostat else { return nil }
    if moves(.power), let isPowered {
      return HouseSetting(ability: .power, value: .string(isPowered ? "off" : "on"))
    }
    if moves(.cover), let position {
      return HouseSetting(
        ability: .cover, value: isMoving ? .string("stop") : .integer(position > 0 ? 0 : 100))
    }
    if moves(.media), let play = told(.media)?.fields["play"]?.word {
      return HouseSetting(ability: .media, value: .string(play == "playing" ? "paused" : "playing"))
    }
    if moves(.vacuum), let now = told(.vacuum)?.word {
      return HouseSetting(
        ability: .vacuum, value: .string(now == "cleaning" ? "docked" : "cleaning"))
    }
    return nil
  }
}

extension HousePart {
  /// The one act that only makes things safer: it needs no signature. It is offered where a tap does not switch, so no
  /// thing has two ways off. Nil when it is so already, and while nobody has said what the thing moves: "off" may be
  /// the button that opens a garage.
  var safer: Act? {
    if limits.unsaid == true { return nil }
    let hasOff = limits.modes?.contains("off") == true
    let modeOff = hasOff ? act("Turn off", .mode, .string("off")) : nil
    if kind == .thermostat { return modeOff }
    guard isGuarded else { return nil }
    let off = act("Turn off", .power, .string("off"))
    return switch kind {
    case .lock: act("Lock", .lock, .string("locked"))
    case .garage, .gate: act("Close", .cover, .integer(0))
    case .valve: act("Close", .cover, .integer(0)) ?? off
    case .heater: off ?? modeOff
    case .cooker, .light, .plug, .switch, .fan, .blind, .speaker, .vacuum: off
    default: nil
    }
  }

  struct Act: Equatable {
    let words: String
    let setting: HouseSetting
  }

  /// A lock in another house can take an explicit request without relying on its last reading.
  var waitsForMac: Bool { kind == .lock && home != nil && reach == .away }

  private func act(_ words: String, _ ability: HouseAbility, _ value: JSONValue) -> Act? {
    let setting = HouseSetting(ability: ability, value: value)
    if waitsForMac, ability == .lock, moves(.lock) {
      if value == .string("locked") { return Act(words: "Lock when back", setting: setting) }
      return choice == .never ? nil : Act(words: "Ask to unlock when back", setting: setting)
    }
    let isSo = told(ability).map(setting.isMet) ?? true
    return moves(ability) && !isSo ? Act(words: words, setting: setting) : nil
  }

  /// What opens a way into the house or lets something heat. The owner signs it each time (R-477).
  var opener: Act? {
    guard isGuarded, limits.unsaid != true, built != true else { return nil }
    let on = act("Turn on", .power, .string("on"))
    return switch kind {
    case .lock: act("Unlock", .lock, .string("unlocked"))
    case .garage, .gate: act("Open", .cover, .integer(100))
    case .valve: act("Open", .cover, .integer(100)) ?? act("Open", .power, .string("on"))
    case .alarm:
      ["disarmed", "off"].first { limits.modes?.contains($0) == true }
        .flatMap { act("Disarm", .mode, .string($0)) }
    case .heater, .cooker, .light, .plug, .switch, .fan, .blind, .speaker, .vacuum: on
    default: nil
    }
  }

  /// The owner says of it what bots and routines may do.
  var hasChoice: Bool {
    isGuarded && limits.unsaid != true && built != true
      && ![.camera, .thermostat, .sensor].contains(kind)
  }

  /// Between which targets it is set without a signature, in tenths of a degree.
  var targets: ClosedRange<Int> {
    let least = limits.min ?? 160
    return least...max(least, limits.max ?? 250)
  }
}

extension HouseSetting {
  /// Whether what a device tells is what was asked. Its steps are coarser than ours, so a step is no difference.
  func isMet(by told: JSONValue) -> Bool {
    func near(_ a: Int?, _ b: Int?, _ by: Int) -> Bool {
      guard let a, let b else { return false }
      return abs(a - b) <= by
    }
    switch ability {
    case .level: return near(value.whole, told.whole, 1)
    case .white: return near(value.whole, told.whole, 60)
    // One that counts in whole degrees Fahrenheit is up to 0.3 degrees off.
    case .target: return near(value.whole, told.whole, 3)
    case .colour:
      let turn = abs((value.fields["hue"]?.whole ?? 0) - (told.fields["hue"]?.whole ?? 0))
      return min(turn, 360 - turn) <= 3
        && near(value.fields["saturation"]?.whole, told.fields["saturation"]?.whole, 2)
    case .cover:
      return value.word == "stop"
        ? told.fields["moving"]?.isTrue == false
        : near(value.whole, told.fields["position"]?.whole, 2)
    case .media:
      return isHeard(in: told.fields)
        ?? near(value.fields["volume"]?.whole, told.fields["volume"]?.whole, 1)
    case .vacuum:
      return value == told || (value.word == "docked" && told.word == "returning")
    default: return value == told
    }
  }

  /// Whether a speaker tells what was asked of it. Of "next" and of a step it says nothing: its answer does. Nil for a
  /// volume.
  private func isHeard(in told: JSONObject) -> Bool? {
    let others = told["with"]?.words
    switch value.word {
    case "next": return false
    case "radio": return told["play"]?.word == "playing" && told["radio"]?.isTrue == true
    case "alone": return others?.isEmpty == true
    case let play?: return told["play"]?.word == play
    case nil: return value.fields["with"]?.word.map { others?.contains($0) == true }
    }
  }

  /// The value in the form in which a device tells it.
  func asTold(before: JSONValue?) -> JSONValue {
    var fields = before?.fields ?? [:]
    switch ability {
    // What a card holds of a door is told already.
    case .cover where !value.fields.isEmpty: return value
    case .cover:
      if let position = value.whole { fields["position"] = .integer(Int64(position)) }
      fields["moving"] = .bool(false)
      return .object(fields)
    case .media: return .object(sound(before: fields))
    default: return value
    }
  }

  private func sound(before: JSONObject) -> JSONObject {
    var fields = before
    switch value.word {
    case "next", "radio":
      fields["play"] = .string("playing")
      // What comes next nobody knows yet.
      if value.word == "next" || fields["radio"]?.isTrue != true {
        fields["title"] = nil
        fields["by"] = nil
      }
    case "alone": fields["with"] = .array([])
    case let play?: fields["play"] = .string(play)
    case nil:
      // How far a step goes the speaker says.
      fields.merge(value.fields.filter { $0.key != "step" }) { $1 }
      if let other = value.fields["with"]?.word { fields["with"] = .array([.string(other)]) }
    }
    return fields
  }
}

// MARK: A speaker

extension HousePart {
  /// It says what it can do beside play, pause and a volume.
  var isSpeaker: Bool { limits.plays != nil && moves(.media) }
  func plays(_ what: HouseLimits.Plays) -> Bool {
    moves(.media) && limits.plays?.contains(what) == true
  }
  var sound: JSONObject { told(.media)?.fields ?? [:] }
  var volume: Int? { sound["volume"]?.whole }
  var isRadio: Bool { sound["radio"]?.isTrue == true }
  /// The other speakers that play the same.
  var with: [PartId] { sound["with"]?.words ?? [] }
  /// The volume above which nothing sets it. The server has the same first one.
  var loudest: Int { limits.loudest ?? 50 }
}
