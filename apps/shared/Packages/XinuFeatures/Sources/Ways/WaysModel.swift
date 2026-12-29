import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// How the owner decides, as the Mac worked it out of what they did. Read while the page is there and kept nowhere on
/// this device.
@MainActor @Observable
final class WaysModel {
  var space: Slug
  private(set) var answer: WaysAnswer?
  /// Why there is nothing to show.
  private(set) var problem: String?
  /// What the owner had said and removed a moment ago. The Mac gives it no more, and a slip is put right here.
  private var takenBack: [WayRow] = []
  let workspace: Workspace

  init(_ workspace: Workspace, space: Slug) {
    self.workspace = workspace
    self.space = space
  }

  /// That of another space is never shown under the name of this one.
  var known: WaysAnswer? {
    guard var known = answer, known.space == space else { return nil }
    let (there, off) = (Set(known.ways.map(\.key)), known.off)
    known.ways += takenBack.filter { !there.contains($0.key) && !off.contains($0.area) }
    return known
  }

  func read() async {
    let space = space
    var parts = URLComponents()
    parts.path = "/ways"
    parts.queryItems = [URLQueryItem(name: "space", value: space)]
    do {
      let read: WaysAnswer = try await workspace.load(parts.string ?? parts.path)
      take(read, of: space)
    } catch is CancellationError {} catch {
      if space == self.space { problem = Words.problem(error) }
    }
  }

  func show(_ space: Slug) {
    guard space != self.space else { return }
    (self.space, takenBack, problem) = (space, [], nil)
  }

  func correct(_ way: WayRow, to words: String) async throws {
    try await say(.correct, ["key": .string(way.key), "text": .string(words)])
    takenBack.removeAll { $0.key == way.key }
  }

  func remove(_ way: WayRow) async throws {
    let space = space
    try await say(.remove, ["key": .string(way.key)])
    // An answer of before stays on the page as removed.
    guard way.sure == .said, !way.isEarlier, space == self.space else { return }
    var way = way
    way.removed = true
    takenBack.removeAll { $0.key == way.key }
    takenBack.append(way)
  }

  /// Words of the owner's are said again, as what was derived beside them may be something else.
  func bringBack(_ way: WayRow) async throws {
    if takenBack.contains(where: { $0.key == way.key }) {
      try await correct(way, to: way.text)
    } else {
      try await say(.restore, ["key": .string(way.key)])
    }
  }

  func learn(_ area: WayArea, _ on: Bool) async throws {
    try await say(.area, ["area": .string(area.rawValue), "on": .bool(on)])
  }

  /// The chat in which the first question stands. Nil: there is none left to ask.
  func startTalk() async throws -> ThreadId? {
    try await say(.talk, [:])
    return answer?.threadId
  }

  func lookAtPast() async throws { try await say(.past, [:]) }

  /// Everything that was learned and said here. Nothing of it can be brought back.
  func clear() async throws {
    try await say(.clear, [:])
    takenBack = []
  }

  private func say(_ act: WaysRequest.Act, _ what: JSONObject) async throws {
    let space = space
    let body: JSONObject = ["space": .string(space), "act": .string(act.rawValue)]
    let read = try await workspace.now(
      Mutation(kind: .other, route: "POST /ways", body: body.merging(what) { $1 }),
      reading: WaysAnswer.self)
    take(read, of: space)
  }

  private func take(_ read: WaysAnswer, of space: Slug) {
    // The owner has gone to another space in the meantime.
    guard space == self.space else { return }
    (answer, problem) = (read, nil)
  }
}

/// One of the three figures of the page, for each of the last weeks.
struct WayFigure: Identifiable {
  struct Week {
    let from: Millis
    let part: Int
    let of: Int
    var share: Double { of > 0 ? Double(part) / Double(of) : 0 }
  }

  let id: String
  let title: String
  /// What a week without any says.
  let nothing: String
  let weeks: [Week]

  var isEmpty: Bool { weeks.allSatisfy { $0.of == 0 } }
  /// The whole time, as one week alone may hold two drafts.
  var line: String {
    let (part, all) = weeks.reduce((0, 0)) { ($0.0 + $1.part, $0.1 + $1.of) }
    guard all > 0 else { return nothing }
    let last = weeks.last.map(words) ?? nothing
    return "\(Self.percent(part, all)) in \(weeks.count) weeks. This week: \(last)"
  }

  func words(_ week: Week) -> String {
    week.of == 0 ? nothing : "\(week.part) of \(week.of)"
  }

  private static func percent(_ part: Int, _ all: Int) -> String {
    (Double(part) / Double(all)).formatted(.percent.precision(.fractionLength(0)))
  }

  static func all(_ weeks: [WayWeek]) -> [Self] {
    func one(
      _ id: String, _ title: String, _ nothing: String, _ count: (WayWeek) -> (Int, Int)
    ) -> Self {
      Self(
        id: id, title: title, nothing: nothing,
        weeks: weeks.map { week in
          let (part, all) = count(week)
          return Week(from: week.from, part: part, of: all)
        })
    }
    return [
      one("sent", "Drafts sent without a change", "no drafts") { ($0.unchanged, $0.sent) },
      one("taken", "Suggestions you took", "no suggestions") { ($0.accepted, $0.suggested) },
      one("twice", "Questions asked twice", "no questions") { ($0.askedTwice, $0.asked) },
    ]
  }
}
