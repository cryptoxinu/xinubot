import Foundation

/// Views that the host accepts and that no person would draw: odd numbers, words without a space, right-to-left text,
/// empty lists, and controls that are gone in the next revision. The same seed always makes the same view.
struct OddViews {
  typealias Object = [String: Any]
  private var random: Seeded
  private var ids = 0

  /// The two revisions of a view, as they come from the host.
  static func view(_ seed: UInt64) -> (first: Object, second: Object) {
    var make = OddViews(random: Seeded(state: seed &* 0x9E37_79B9_7F4A_7C15 &+ 1))
    return make.both()
  }

  /// SplitMix64.
  struct Seeded: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
      state &+= 0x9E37_79B9_7F4A_7C15
      var z = state
      z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
      z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
      return z ^ (z >> 31)
    }
  }

  private init(random: Seeded) { self.random = random }

  // MARK: Chance

  private mutating func one(in count: Int) -> Bool {
    Int.random(in: 0..<count, using: &random) == 0
  }
  private mutating func some(_ range: ClosedRange<Int>) -> Int {
    .random(in: range, using: &random)
  }
  private mutating func pick<T>(_ all: [T]) -> T { all.randomElement(using: &random)! }
  private mutating func id(_ kind: String) -> String {
    ids += 1
    return "\(kind)\(ids)"
  }

  // MARK: Words and numbers

  private static let words = [
    "Milk", "Oat flour", "A", "", " ", "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichen",
    "Pneumonoultramicroscopicsilicovolcanoconiosis", "رحلة إلى لشبونة في الربيع", "קפה של הבוקר",
    "Trip رحلة 3 of 5", "東京都千代田区丸の内一丁目九番一号", "👩‍👩‍👧‍👦🏳️‍🌈👍🏽", "Z̸̢̛a̵l̶g̷o̸",
    "two\nlines\n\nand more", "tab\there", "\u{202E}turned around", "soft\u{AD}hyphen\u{AD}s",
    "a\u{200B}b\u{200B}c", "1,234.50 EUR", "12.500 EUR", "2027-03-11", "09:30", "-", "–", "%",
    "It rained all night and the river came up to the second step of the stairs behind the mill",
  ]

  private mutating func word(_ most: Int) -> String {
    var word = pick(Self.words)
    if one(in: 9) { word = String(repeating: word.isEmpty ? "x" : word, count: some(2...9)) }
    if one(in: 14) { word = String(repeating: "W", count: most) }
    // The host takes out what is not seen, and breaks stand only in long texts.
    word.unicodeScalars.removeAll { "\u{202E}\u{200B}\u{AD}".unicodeScalars.contains($0) }
    if most < 4000 { word = word.replacing(#/\s+/#, with: " ") }
    return OddViews.cut(word, to: most)
  }

  /// The host refuses a heading that names another number than the rows make.
  private mutating func heading(_ most: Int = 80) -> String {
    var heading = title(most)
    while heading.contains(where: \.isNumber) || heading.contains("two") { heading = title(most) }
    return heading
  }

  /// A title says something.
  private mutating func title(_ most: Int) -> String {
    let word = word(most)
    return word.allSatisfy(\.isWhitespace) ? "Untitled" : word
  }

  /// The host counts the parts of a letter, as JavaScript does.
  private static func cut(_ text: String, to most: Int) -> String {
    var cut = text
    while cut.utf16.count > most { cut.removeLast() }
    return cut
  }

  private mutating func number() -> Double {
    switch some(0...11) {
    case 0: 0
    case 1: -0.0
    case 2: 1e15
    case 3: -1e15
    case 4: 1e-9
    case 5: .random(in: -1...1, using: &random)
    case 6: 999_999.995
    case 7: 0.1 + 0.2
    case 8: Double(some(-5...5))
    default: (.random(in: -2000...90_000, using: &random) * 100).rounded() / 100
    }
  }

  private static let units = [
    "EUR", "€", "$", "min", "h", "%", "°", "×", "kg", "games", "EUR a month", "kilometres an hour",
  ]

  private mutating func value() -> Any {
    one(in: 4) ? word(200) : number()
  }

  private mutating func day() -> String {
    "2027-0\(some(1...9))-\(some(10...28))"
  }
  private mutating func moment() -> String {
    let time = "\(some(10...23)):\(some(10...59))"
    return pick([day(), "\(day())T\(time)"])
  }

  // MARK: Blocks

  private static let states = ["done", "now", "next", "problem", "need", "not_checked"]

  private mutating func rows(_ actions: [String]) -> [Object] {
    let count = one(in: 6) ? 0 : one(in: 25) ? 60 : some(1...7)
    let (hasGroups, hasSpark) = (one(in: 4), one(in: 5))
    return (0..<count).map { place in
      var row: Object = ["id": "r\(place)", "title": title(200)]
      if one(in: 2) { row["detail"] = word(600) }
      if one(in: 2) { row["end"] = value() }
      if one(in: 5) { row["endNote"] = value() }
      if one(in: 5) { row["done"] = one(in: 2) }
      if one(in: 4) { row["state"] = pick(Self.states) }
      if one(in: 4) { row["at"] = moment() }
      if one(in: 5) { row["emoji"] = pick(["🥖", "👩‍👩‍👧‍👦", "🏳️‍🌈"]) }
      if one(in: 5) { row["letters"] = pick(["K", "WWWW", "ע"]) }
      if hasSpark { row["spark"] = (0..<some(0...9)).map { _ in number() } }
      if hasGroups { row["group"] = pick(["First", "Second", word(80)]) }
      if one(in: 9) { row["tag"] = word(24) }
      if one(in: 9) { row["keep"] = true }
      if one(in: 9) { row["pick"] = true }
      if one(in: 9) { row["isTotal"] = true }
      if one(in: 5) { row["cells"] = ["kind": pick(["a", "b"]), "n": number()] }
      if one(in: 5), !actions.isEmpty { row["action"] = pick(actions) }
      return row
    }
  }

  private mutating func list(_ actions: [String]) -> Object {
    var block: Object = ["type": "list", "id": id("list"), "rows": rows(actions)]
    if !one(in: 4) { block["title"] = heading() }
    if one(in: 3) { block["aside"] = heading() }
    if one(in: 3) { block["unit"] = pick(Self.units) }
    if one(in: 5) { block["means"] = word(120) }
    if one(in: 2) {
      block["lead"] = pick(["tick", "number", "state", "time", "emoji", "letters", "avatar"])
    }
    if one(in: 5) { block["sort"] = pick(["-end", "title", "n"]) }
    return block
  }

  private mutating func table(_ actions: [String]) -> Object {
    let kinds = ["number", "money", "duration", "percent", "change"]
    let extra = (0..<some(0...5)).map { place -> Object in
      var column: Object = ["key": "c\(place)", "title": title(80)]
      if !one(in: 4) { column["kind"] = pick(kinds) }
      if one(in: 2) { column["unit"] = pick(Self.units) }
      if one(in: 4) { column["decimals"] = some(0...6) }
      return column
    }
    let numbers = extra.filter { $0["kind"] != nil }.compactMap { $0["key"] as? String }
    let count = one(in: 6) ? 0 : some(1...9)
    let rows = (0..<count).map { place -> Object in
      var cells: Object = ["name": title(90), "kind": pick(["a", "b"])]
      for column in extra {
        guard let key = column["key"] as? String else { continue }
        if column["kind"] == nil {
          cells[key] = word(90)
        } else if !(place > 0 && one(in: 6)) {
          cells[key] = number()
        }
      }
      var row: Object = ["id": "t\(place)", "cells": cells]
      if one(in: 7) { row["state"] = pick(Self.states) }
      if one(in: 9) { row["tag"] = word(24) }
      if one(in: 5), !actions.isEmpty { row["action"] = pick(actions) }
      if one(in: 9) { row["isTotal"] = true }
      return row
    }
    var block: Object = [
      "type": "table", "id": id("table"), "rows": rows,
      "columns": [["key": "name", "title": title(80)]] + extra,
    ]
    if !one(in: 4) { block["title"] = heading() }
    if !numbers.isEmpty, count > 0, one(in: 2) { block["total"] = [pick(numbers)] }
    if !numbers.isEmpty, one(in: 3) { block["sort"] = "-" + pick(numbers) }
    return block
  }

  private mutating func chart() -> Object {
    let kind = pick(["line", "area", "bars"])
    let count = one(in: 5) ? 1 : one(in: 9) ? 300 : some(2...16)
    let isDays = one(in: 2)
    let names = (0..<count).map { place in
      isDays
        ? "20\(20 + place / 336)-\(10 + place / 28 % 3)-\(10 + place % 19)" : "\(place) \(word(20))"
    }
    let x = Array(NSOrderedSet(array: names)) as? [String] ?? names
    var lines: [Object] = []
    for place in 0..<some(1...5) {
      var line: Object = [
        "name": "\(place) \(OddViews.cut(word(50), to: 50))", "values": x.map { _ in number() },
      ]
      if one(in: 4) { line["quiet"] = true }
      lines.append(line)
    }
    var block: Object = [
      "type": "chart", "id": id("chart"), "kind": kind, "x": x, "series": lines,
    ]
    if one(in: 2) { block["title"] = heading() }
    if one(in: 2) { block["unit"] = pick(Self.units) }
    if one(in: 4) { block["goal"] = number() }
    if one(in: 3), let name = x.last { block["pick"] = [name] }
    if one(in: 3) { block["means"] = word(120) }
    return block
  }

  private mutating func calendar(_ actions: [String]) -> Object {
    let kind = pick(["week", "month", "day"])
    let month = "2027-0\(some(1...9))"
    var block: Object = ["type": "calendar", "id": id("calendar"), "kind": kind]
    if kind == "day" { block["day"] = "\(month)-11" }
    if kind == "week" { (block["from"], block["to"]) = ("\(month)-08", "\(month)-14") }
    if kind == "month" { (block["from"], block["to"]) = ("\(month)-01", "\(month)-28") }
    block["events"] = (0..<some(0...6)).map { place -> Object in
      let day = kind == "day" ? "11" : "\(some(10...14))"
      let start = some(0...23)
      var event: Object = ["id": "e\(place)", "title": title(200), "at": "\(month)-\(day)"]
      if !one(in: 4) {
        event["at"] = "\(month)-\(day)T\(start < 10 ? "0" : "")\(start):05"
        if one(in: 2) { event["until"] = "\(month)-\(day)T\(start < 10 ? "0" : "")\(start):06" }
      }
      if one(in: 3) { event["detail"] = word(600) }
      if one(in: 4), !actions.isEmpty { event["action"] = pick(actions) }
      return event
    }
    if kind == "month", one(in: 2) {
      block["values"] = (10..<some(11...28)).map { ["day": "\(month)-\($0)", "value": number()] }
      if one(in: 2) { block["max"] = abs(number()) }
    }
    if one(in: 2) { block["title"] = heading() }
    return block
  }

  private mutating func timeline(_ actions: [String]) -> Object {
    let events = (0..<some(0...9)).map { place -> Object in
      var event: Object = ["id": "v\(place)", "title": title(200)]
      if !one(in: 4) { event["at"] = moment() }
      if one(in: 3) { event["detail"] = word(600) }
      if one(in: 3) { event["state"] = pick(Self.states) }
      if one(in: 5) { event["leg"] = word(200) }
      if one(in: 6) { event["day"] = word(40) }
      if one(in: 6) { event["tag"] = word(24) }
      if one(in: 5), !actions.isEmpty { event["action"] = pick(actions) }
      return event
    }
    return ["type": "timeline", "id": id("timeline"), "title": heading(), "events": events]
  }

  private mutating func stat(_ actions: [String]) -> Object {
    var block: Object = ["type": "stat", "id": id("stat"), "value": value()]
    if !one(in: 4) { block["label"] = heading() }
    if one(in: 2) { block["unit"] = pick(Self.units) }
    if one(in: 3) { block["note"] = value() }
    if one(in: 4) { block["change"] = number() }
    if one(in: 5) { block["goal"] = number() }
    if one(in: 5) { block["until"] = moment() }
    if one(in: 5), !actions.isEmpty { block["action"] = pick(actions) }
    return block
  }

  // MARK: Drawings

  private mutating func headed(_ type: String) -> Object {
    var block: Object = ["type": type, "id": id(type)]
    if one(in: 2) { block["title"] = heading() }
    if one(in: 4) { block["aside"] = heading() }
    return block
  }

  private mutating func board() -> Object {
    let hasLetters = one(in: 2)
    var block = headed("board")
    block["lanes"] = (0..<some(1...6)).map { place -> Object in
      let count = one(in: 4) ? 0 : one(in: 20) ? 40 : some(1...8)
      var lane: Object = ["id": "l\(place)", "title": "\(place)" + title(70)]
      if hasLetters { lane["letter"] = pick(["S", "WWWW", "ע"]) }
      lane["tokens"] = (0..<count).map { thing -> Object in
        var token: Object = ["id": "k\(place)_\(thing)", "title": title(80)]
        if one(in: 3) { token["emoji"] = pick(["🥖", "👩‍👩‍👧‍👦"]) }
        if one(in: 5) { token["letters"] = "WWWW" }
        if one(in: 9) { token["pick"] = true }
        return token
      }
      return lane
    }
    if one(in: 3) { block["means"] = title(120) }
    return block
  }

  private mutating func tree() -> Object {
    let kind = pick(["cup", "family", "chain"])
    let count = one(in: 12) ? 40 : some(1...9)
    var block = headed("tree")
    block["kind"] = kind
    block["nodes"] = (0..<count).map { place -> Object in
      var node: Object = ["id": "n\(place)", "title": one(in: 2) ? "Ade" : title(200)]
      if place > 0, !one(in: 8) { node["to"] = "n\(some(0...place - 1))" }
      if one(in: 3) { node["detail"] = title(200) }
      if one(in: 3) { node["round"] = title(60) }
      if one(in: 9) { node["pick"] = true }
      if kind == "cup", one(in: 2) {
        node["title"] = nil
        node["sides"] = [["title": title(80), "score": number()], ["title": "Rui"]] as [Object]
      }
      return node
    }
    if one(in: 3) { block["means"] = title(120) }
    return block
  }

  private mutating func drawing() -> Object {
    var block = headed("drawing")
    let kinds = ["room", "wall", "door", "table", "seat", "seat", "seat", "plate", "label"]
    block["shapes"] = (0..<(one(in: 12) ? 90 : some(1...20))).map { place -> Object in
      var shape: Object = [
        "id": "h\(place)", "kind": pick(kinds), "x": some(0...100), "y": some(0...100),
      ]
      if one(in: 2) { (shape["w"], shape["h"]) = (some(0...100), some(0...100)) }
      if one(in: 5) { (shape["x2"], shape["y2"]) = (some(0...100), some(0...100)) }
      if one(in: 5) { shape["turn"] = some(-360...360) }
      if one(in: 2) { shape["title"] = title(80) }
      if one(in: 9) { shape["pick"] = true }
      return shape
    }
    return block
  }

  private mutating func map() -> Object {
    var block = headed("map")
    let isNear = one(in: 2)
    block["stops"] = (0..<some(0...12)).map { place -> Object in
      var stop: Object = ["id": "p\(place)", "title": title(200)]
      if !one(in: 8) {
        stop["lat"] = isNear ? 38 + Double(some(0...99)) / 1000 : Double(some(-90...90))
        stop["lon"] = isNear ? -9 + Double(some(0...99)) / 1000 : Double(some(-180...180))
      }
      if one(in: 4) { stop["place"] = title(300) }
      if one(in: 4) { stop["at"] = moment() }
      if one(in: 4) { stop["state"] = pick(Self.states) }
      return stop
    }
    if one(in: 2) { block["route"] = true }
    return block
  }

  private mutating func timer() -> Object {
    var block: Object = ["type": "timer", "id": id("timer"), "label": heading()]
    if one(in: 2) {
      block["until"] = moment()
    } else {
      block["seconds"] = pick([1, 59, 60, 3600, 604_800])
    }
    return block
  }

  private mutating func text() -> Object {
    var block: Object = ["type": "text", "id": id("text"), "text": title(4000)]
    if one(in: 3) { block["strong"] = word(200) }
    if one(in: 4) { block["kind"] = "warning" }
    return block
  }

  private mutating func control() -> Object {
    let options = (0..<some(1...7)).map { ["id": "o\($0)", "title": "\($0)" + title(180)] }
    switch some(0...4) {
    case 0:
      var (low, high) = (number(), number())
      if low == high { high += 1 }
      if low > high { swap(&low, &high) }
      var block: Object = [
        "type": "slider", "id": id("slider"), "label": heading(), "min": low, "max": high,
        "value": low / 2 + high / 2,
      ]
      if one(in: 3) { block["words"] = ["little", word(40), "much"] }
      if one(in: 3) { block["unit"] = pick(Self.units) }
      if one(in: 3) { block["step"] = abs(number()) }
      return block
    case 1:
      let at = pick([0, 3, -999_999, 1_000_000_000])
      return [
        "type": "stepper", "id": id("stepper"), "label": heading(), "min": at - 1, "max": at + 5,
        "value": at,
      ]
    case 2:
      return [
        "type": "picker", "id": id("picker"), "label": heading(), "kind": "one", "options": options,
        "value": "o0",
      ]
    case 3:
      return [
        "type": "field", "id": id("field"), "label": "Words", "value": word(4000),
        "lines": pick(["one", "few"]),
      ]
    default:
      return [
        "type": "choice", "id": id("choice"), "label": heading(),
        "kind": pick(["chips", "segment", "answers"]), "options": options, "many": one(in: 2),
        "value": ["o0"],
      ]
    }
  }

  // MARK: View

  private mutating func both() -> (Object, Object) {
    let actions = (0..<some(0...4)).map { place -> Object in
      let does: Object =
        one(in: 4) ? ["local": ["op": "copy"]] : ["ask": "Say more about number \(place)"]
      var action: Object = ["id": "act\(place)", "label": title(40), "does": does]
      if one(in: 2) { action["role"] = pick(["soft", "quiet"]) }
      return action
    }
    let names = actions.compactMap { $0["id"] as? String }
    let controls = (0..<some(0...2)).map { _ in control() }
    var blocks = (0..<some(1...3)).map { _ in
      switch some(0...12) {
      case 8: board()
      case 9: tree()
      case 10: drawing()
      case 11: map()
      case 12: timer()
      case 0, 1: list(names)
      case 2: table(names)
      case 3: chart()
      case 4: calendar(names)
      case 5: timeline(names)
      case 6: stat(names)
      default: text()
      }
    }
    // What stands only for a choice, and rows that a choice picks out.
    for control in controls where control["type"] as? String == "choice" {
      guard let name = control["id"] as? String, one(in: 2) else { continue }
      let place = some(0...blocks.count - 1)
      blocks[place]["when"] = ["field": name, "is": pick(["o0", "o1"])]
    }
    var all = controls + blocks
    all.shuffle(using: &random)
    let first = view(all, actions, rev: 1, isInTabs: one(in: 6))
    // The next revision: some controls are gone, some parts are empty, a list has other rows.
    let gone = Set(controls.compactMap { $0["id"] as? String }.filter { _ in one(in: 2) })
    var next = all.filter { !gone.contains($0["id"] as? String ?? "") }
    for place in next.indices {
      if let when = next[place]["when"] as? Object, gone.contains(when["field"] as? String ?? "") {
        next[place]["when"] = nil
      }
      if next[place]["type"] as? String == "list", one(in: 2) { next[place]["rows"] = rows(names) }
      if next[place]["type"] as? String == "choice" {
        next[place]["options"] = [["id": "o0", "title": "Only this"]]
      }
    }
    return (first, view(next, actions, rev: 2, isInTabs: false))
  }

  private mutating func view(_ blocks: [Object], _ actions: [Object], rev: Int, isInTabs: Bool)
    -> Object
  {
    var view: Object = [
      "v": 1, "id": "vw_01JZ0000000000000000000096", "rev": rev, "title": title(80),
      "blocks": blocks, "asOf": 1_804_800_000_000,
    ]
    let names = blocks.compactMap { $0["id"] as? String }
    if isInTabs, names.count > 1 {
      let half = names.count / 2
      let tabs: [Object] = [
        ["id": "one", "title": title(80), "blocks": Array(names[..<half])],
        ["id": "two", "title": "2" + title(70), "blocks": Array(names[half...])],
      ]
      view["blocks"] = [["type": "tabs", "id": "tabs", "tabs": tabs] as Object] + blocks
    }
    if !actions.isEmpty { view["actions"] = actions }
    if one(in: 4) { view["aside"] = value() }
    if one(in: 5) { view["fixed"] = [["kind": "untrusted", "text": title(600)]] }
    return view
  }
}
