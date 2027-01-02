import Foundation
import XinuCards
import XinuProtocol

/// Fixed hours that a pill can say and change: one time on every day, on workdays or on one day of the week.
struct RoutineClock: Equatable {
  enum Days: Hashable {
    case every, workdays
    /// 0 is Sunday, as the Mac counts.
    case one(Int)
  }
  var hour: Int
  var minute: Int
  var days: Days

  init(hour: Int, minute: Int, days: Days) {
    (self.hour, self.minute, self.days) = (hour, minute, days)
  }

  /// Nil for hours that take more words than that. Those are changed by saying so.
  init?(_ start: JSONObject) {
    guard start["kind"] == .string("cron"), start["nth"] == nil, start["step"] == nil,
      case .string(let expr)? = start["expr"]
    else { return nil }
    let parts = expr.split(separator: " ").map(String.init)
    guard parts.count == 5, parts[2] == "*", parts[3] == "*", let minute = Int(parts[0]),
      let hour = Int(parts[1]), (0..<60).contains(minute), (0..<24).contains(hour)
    else { return nil }
    switch parts[4] {
    case "*": days = .every
    case "1-5": days = .workdays
    default:
      guard let day = Int(parts[4]), (0...7).contains(day) else { return nil }
      days = .one(day % 7)
    }
    (self.hour, self.minute) = (hour, minute)
  }

  var expr: String {
    let day =
      switch days {
      case .every: "*"
      case .workdays: "1-5"
      case .one(let day): "\(day)"
      }
    return "\(minute) \(hour) * * \(day)"
  }

  static func words(_ days: Days) -> String {
    switch days {
    case .every: "every day"
    case .workdays: "every weekday"
    case .one(let day): "every \(IdeaWords.day(day))"
    }
  }

  var words: String { "\(Self.words(days)) at \(String(format: "%02d:%02d", hour, minute))" }
}

/// A part of the sentence that says what a routine does. Each is one field that is set.
enum RoutinePart: String, CaseIterable {
  case when, zone, work, check, why, tools, tells, space, each, daily, mind, missed, priority,
    stops, ends
}

/// The routine as the owner is changing it. What this app does not know goes back as it came.
struct RoutineDraft: Equatable {
  enum Piece: Equatable {
    case words(String)
    case pill(RoutinePart, String)
  }

  private(set) var fields: JSONObject
  /// The version that the owner saw when they began.
  var version: Int
  /// Which routine, and which state of it, that was. A Mac from before the tags names none.
  var tag: String?
  /// How the Mac says when it starts. It holds until the owner chooses other hours.
  let when: String
  private let start: JSONValue?

  init(_ fields: JSONObject, version: Int, tag: String? = nil, when: String) {
    (self.fields, self.version, self.tag, self.when) = (fields, version, tag, when)
    start = fields["trigger"]
  }

  // MARK: What is set

  subscript(name: String) -> JSONValue? { fields[name] }

  private func object(_ name: String) -> JSONObject? {
    if case .object(let value)? = fields[name] { value } else { nil }
  }
  private func text(_ name: String, in object: JSONObject? = nil) -> String? {
    if case .string(let value)? = (object ?? fields)[name] { value } else { nil }
  }
  private func number(_ name: String, in object: JSONObject? = nil) -> Int? {
    if case .integer(let value)? = (object ?? fields)[name] { Int(value) } else { nil }
  }

  var trigger: JSONObject { object("trigger") ?? [:] }
  var clock: RoutineClock? { RoutineClock(trigger) }
  var zone: String? { text("tz", in: trigger) }
  var notify: String? { object("delivery").flatMap { text("notify", in: $0) } }
  var each: Int { object("budget").flatMap { number("perRunMicro", in: $0) } ?? 0 }
  var daily: Int { object("budget").flatMap { number("perDayMicro", in: $0) } ?? 0 }
  var stopsAfter: Int? { number("stopAfterResults") }
  var ends: Int? { number("expiresAt") }
  /// The morning card always comes with a notice, and has its own check.
  var isMorningCard: Bool { fields["brief"] == .bool(true) }
  var tools: [String] {
    guard case .array(let all)? = fields["tools"] else { return [] }
    return all.compactMap { if case .string(let name) = $0 { name } else { nil } }
  }

  // MARK: The sentence

  /// Words and pills in the order in which they are read. A field that is not set has no pill.
  func sentence(_ calendar: Calendar = .current) -> [Piece] {
    var all: [Piece] = []
    func say(_ before: String, _ part: RoutinePart, _ words: String, _ after: String? = nil) {
      all += [.words(before), .pill(part, words)]
      if let after { all.append(.words(after)) }
    }
    say("It starts", .when, hours)
    if let zone, trigger["kind"] == .string("cron") {
      say("on the clock", .zone, Self.words(zone: zone))
    }
    say("and does this:", .work, work)
    if fields["gate"] != nil { say("It goes on only when", .check, "its check says so") }
    if let why = text("why") { say("It thinks anew each time:", .why, Self.short(why)) }
    if text("prompt") != nil || fields["task"] != nil || !tools.isEmpty {
      say("It may use", .tools, Self.words(tools: tools.count))
    }
    if let notify {
      say(
        "It tells you", .tells, isMorningCard ? "with your morning card" : Self.words(tells: notify)
      )
    }
    if let space = object("delivery").flatMap({ text("space", in: $0) }) {
      say("in", .space, Words.space(space))
    }
    if daily > 0 {
      say("It may spend", .each, Money.words(each), "each time")
      say("and", .daily, Money.words(daily), "a day")
      say("and thinks with", .mind, mind)
    }
    if let missed = text("missed") {
      say("If its time was missed,", .missed, Self.words(missed: missed))
    }
    if let priority = text("priority") { say("It has", .priority, RoutineWords.priority(priority)) }
    if let stopsAfter { say("It stops after", .stops, Self.words(results: stopsAfter)) }
    if let ends {
      let day = Date(millis: ends).formatted(
        Date.FormatStyle(calendar: calendar, timeZone: calendar.timeZone)
          .day().month(.abbreviated).year())
      say("It ends on", .ends, day)
    }
    return all
  }

  /// The hours as the Mac says them, without the place, which has a pill of its own. What the owner chose here is said
  /// in the same words, and the days that are left out stay behind it.
  private var hours: String {
    guard case .object(let first)? = start, first["kind"] == .string("cron"),
      let zone = text("tz", in: first)
    else { return when }
    let place = zone == "owner" ? ", where you are" : ", \(Self.place(zone)) time"
    let parts = when.split(separator: place, maxSplits: 1, omittingEmptySubsequences: false)
    guard parts.count == 2 else {
      return fields["trigger"] == start ? when : clock?.words ?? when
    }
    let isSame = trigger["expr"] == first["expr"]
    return (isSame ? String(parts[0]) : clock?.words ?? String(parts[0])) + parts[1]
  }

  /// The whole text behind a pill that shows only its beginning. Nil where the pill says all of it.
  func whole(_ part: RoutinePart) -> String? {
    switch part {
    case .work:
      text("prompt") ?? object("script").flatMap { text("source", in: $0) }
        ?? (fields["task"] ?? fields["job"]).flatMap(Self.pretty)
    case .check:
      object("gate").flatMap { text("source", in: $0) } ?? fields["gate"].flatMap(Self.pretty)
    case .why: text("why")
    case .when:
      clock == nil && trigger["kind"] != .string("once")
        ? fields["trigger"].flatMap(Self.pretty) : nil
    case .tools: tools.isEmpty ? nil : tools.joined(separator: "\n")
    default: nil
    }
  }

  private var work: String {
    if let prompt = text("prompt") { return Self.short(prompt) }
    if let task = object("task") {
      return Self.short(text("name", in: task) ?? "something it learnt")
    }
    return fields["script"] == nil ? "what comes with Xinu Bot" : "a small program"
  }
  private var mind: String {
    if fields["models"] != nil { return "a choice of its own" }
    return Self.words(mind: text("model") ?? "")
  }

  static func words(zone: String) -> String {
    zone == "owner" ? "wherever you are" : "of \(place(zone))"
  }
  /// `Europe/Berlin` as people say it, and as the Mac does.
  private static func place(_ zone: String) -> String {
    (zone.split(separator: "/").last.map(String.init) ?? zone).replacing("_", with: " ")
  }
  static func words(tells: String) -> String {
    switch tells {
    case "push": "with a notice"
    case "inbox": "in “Needs you”"
    case "log": "only in its chat"
    case "brief": "with the morning card"
    default: "in a way that this app does not know"
    }
  }
  static func words(mind: String) -> String {
    mind == "primary" ? "what its bot uses" : "what you chose for background work"
  }
  static func words(missed: String) -> String {
    missed == "skip" ? "it is left out" : "it makes up for it once"
  }
  static func words(results: Int) -> String { results == 1 ? "1 result" : "\(results) results" }
  static func words(tools: Int) -> String {
    switch tools {
    case 0: "nothing else"
    case 1: "1 tool"
    default: "\(tools) tools"
    }
  }

  private static let mostLetters = 48
  private static func short(_ text: String) -> String {
    let line = MarkedText.legible(text)
    return line.count <= mostLetters
      ? line : line.prefix(mostLetters).trimmingCharacters(in: .whitespaces) + "…"
  }
  private static func pretty(_ value: JSONValue) -> String? {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(value)).map { String(decoding: $0, as: UTF8.self) }
  }

  // MARK: Changes

  private mutating func set(_ name: String, in object: String, _ value: JSONValue) {
    var inside = self.object(object) ?? [:]
    inside[name] = value
    fields[object] = .object(inside)
  }

  mutating func set(clock: RoutineClock) {
    guard self.clock != nil else { return }
    set("expr", in: "trigger", .string(clock.expr))
  }
  mutating func set(zone: String) {
    guard trigger["kind"] == .string("cron") else { return }
    set("tz", in: "trigger", .string(zone))
  }
  mutating func set(tells: String) {
    guard !isMorningCard else { return }
    set("notify", in: "delivery", .string(tells))
  }
  /// A day never allows less than one time costs.
  mutating func set(each micro: Int) {
    set("perRunMicro", in: "budget", .integer(Int64(micro)))
    if daily < micro { set("perDayMicro", in: "budget", .integer(Int64(micro))) }
  }
  mutating func set(daily micro: Int) {
    set("perDayMicro", in: "budget", .integer(Int64(max(micro, each))))
  }
  mutating func set(missed: String) { fields["missed"] = .string(missed) }
  mutating func set(priority: String) { fields["priority"] = .string(priority) }
  /// A choice of its own that was made by name goes with it.
  mutating func set(mind: String) {
    fields["model"] = .string(mind)
    fields["models"] = nil
  }
  mutating func set(stopsAfter: Int?) {
    fields["stopAfterResults"] = stopsAfter.map { .integer(Int64($0)) }
  }
  mutating func set(ends: Millis?) { fields["expiresAt"] = ends.map { .integer(Int64($0)) } }
  mutating func takeOut(tool: String) {
    fields["tools"] = .array(tools.filter { $0 != tool }.map { .string($0) })
  }
}
