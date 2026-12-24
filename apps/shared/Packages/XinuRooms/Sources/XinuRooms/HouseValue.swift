import Foundation
import XinuProtocol

/// A value of the house in the form that its ability gives it (contracts, section 7). What has another form is nil.
extension JSONValue {
  var word: String? { if case .string(let word) = self { word } else { nil } }
  var whole: Int? { if case .integer(let whole) = self { Int(whole) } else { nil } }
  var fields: JSONObject { if case .object(let fields) = self { fields } else { [:] } }
  var isTrue: Bool? { if case .bool(let isTrue) = self { isTrue } else { nil } }
}

extension HousePart {
  /// What the part has told, or what is asked of it: the caller hands over the states it means.
  func told(_ ability: HouseAbility) -> JSONValue? { state.first { $0.ability == ability }?.value }

  var isPowered: Bool? { told(.power)?.word.map { $0 == "on" } }
  var level: Int? { told(.level)?.whole }
  var target: Int? { told(.target)?.whole }
  var position: Int? { told(.cover)?.fields["position"]?.whole }
  var isMoving: Bool { told(.cover)?.fields["moving"]?.isTrue == true }
  var temperature: Int? { told(.sensor)?.fields["temperature"]?.whole }

  /// Only a person at the door, a signature or a refusal ends what it does.
  var isGuarded: Bool { `class` == .guarded }
  /// The last answer is as good as a new one: a sensor with a battery sleeps between two of them.
  var answers: Bool { reach == .ok || reach == .sleeping }

  /// An ability that is shown and that a control moves.
  func moves(_ ability: HouseAbility) -> Bool { abilities.contains(ability) && !onlyTells(ability) }

  // The field `tellsOnly` of the limits comes with the next join of L92a.
  func onlyTells(_ ability: HouseAbility) -> Bool { false }

  /// What a tap asks for: always a value, never "the other one". Nil where a tap opens the thing instead: it is
  /// guarded, it only tells, or nobody knows how it is now.
  var flip: HouseSetting? {
    guard !isGuarded else { return nil }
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
  /// The one act that only makes things safer: it needs no signature. Nil when it is so already.
  var safer: (words: String, setting: HouseSetting)? {
    func act(_ words: String, _ ability: HouseAbility, _ value: JSONValue) -> (
      String, HouseSetting
    )? {
      let isSo = told(ability).map(HouseSetting(ability: ability, value: value).isMet) ?? true
      return moves(ability) && !isSo
        ? (words, HouseSetting(ability: ability, value: value)) : nil
    }
    return switch kind {
    case .lock: act("Lock", .lock, .string("locked"))
    case .garage, .gate: act("Close", .cover, .integer(0))
    case .valve: act("Close", .cover, .integer(0)) ?? act("Turn off", .power, .string("off"))
    case .cooker, .heater, .plug: act("Turn off", .power, .string("off"))
    default: nil
    }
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
    case .colour:
      let turn = abs((value.fields["hue"]?.whole ?? 0) - (told.fields["hue"]?.whole ?? 0))
      return min(turn, 360 - turn) <= 3
        && near(value.fields["saturation"]?.whole, told.fields["saturation"]?.whole, 2)
    case .cover:
      return value.word == "stop"
        ? told.fields["moving"]?.isTrue == false
        : near(value.whole, told.fields["position"]?.whole, 2)
    case .media:
      return value.word.map { told.fields["play"]?.word == $0 }
        ?? near(value.fields["volume"]?.whole, told.fields["volume"]?.whole, 1)
    case .vacuum:
      return value == told || (value.word == "docked" && told.word == "returning")
    default: return value == told
    }
  }

  /// The value in the form in which a device tells it.
  func asTold(before: JSONValue?) -> JSONValue {
    var fields = before?.fields ?? [:]
    switch ability {
    case .cover:
      if let position = value.whole { fields["position"] = .integer(Int64(position)) }
      fields["moving"] = .bool(false)
      return .object(fields)
    case .media:
      if let play = value.word { fields["play"] = .string(play) }
      return .object(fields.merging(value.fields) { $1 })
    default: return value
    }
  }
}
