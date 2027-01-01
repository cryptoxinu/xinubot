import Foundation
import XinuPlatform
import XinuProtocol
import XinuStore

/// For the pages, which know no platform.
public typealias OwnerMeetings = XinuPlatform.OwnerMeetings

/// The meetings as the Mac with the bots has them (W8). No table of this device holds one.
extension Workspace {
  /// The newest first. `before`: those that began before this one.
  public func meetings(before: MeetingId? = nil) async throws -> MeetingsPage {
    try await read("/meetings" + (before.map { "?before=\($0)" } ?? ""))
  }

  public func meeting(_ id: MeetingId) async throws -> MeetingPage {
    try await read("/meetings/\(id)")
  }

  /// The owner ends one that another device of theirs is taking.
  public func endMeeting(_ id: MeetingId) async throws {
    try await now(Mutation(kind: .other, route: "POST /meetings/\(id)/end", body: Self.ends(now())))
  }

  /// Where something of the owner's goes that belongs to no talk yet: their first bot, in a space of its own.
  func house() async -> (bot: Slug, space: Slug)? {
    let bots = (try? await activeBots()) ?? []
    guard let bot = bots.first(where: \.primary) ?? bots.first else { return nil }
    let usual: Slug = "personal"
    return (bot.slug, bot.spaces.contains(usual) ? usual : bot.spaces.first ?? usual)
  }

  fileprivate static func ends(_ time: Date) -> JSONObject {
    ["endedAt": .integer(Int64(time.millis))]
  }
}

/// What this Mac has heard goes to the bots, also while the app is locked: it holds nothing of theirs that the owner would
/// have to unlock, and a meeting is longer than the app stays open by itself.
extension Client {
  private static let meetingPatience: Duration = .seconds(20)

  /// `op`: the same for every try, so that one meeting begins once. `thread` nil: a talk of its own, with the bot that
  /// keeps the house.
  public func beginMeeting(
    as op: UUID, in thread: ThreadId?, title: String, sound: MeetingSound,
    at start: Date
  ) async throws -> MeetingRecord {
    var body: JSONObject = [
      "sound": .string(sound.rawValue), "startedAt": .integer(Int64(start.millis)),
    ]
    if !title.isEmpty { body["title"] = .string(title) }
    if let thread {
      body["threadId"] = .string(thread)
    } else {
      let house = try await borrow { workspace, _ in await workspace.house() }
      guard let house else { throw DaemonError.unreadable }
      body["bot"] = .string(house.bot)
      body["space"] = .string(house.space)
    }
    let answer: MeetingAnswer = try await say("POST /meetings", body, as: op)
    return answer.meeting
  }

  /// Without lines it only asks how the meeting stands. A line that is there already stays as it is.
  public func add(_ lines: [MeetingLine], to id: MeetingId) async throws -> MeetingLinesAnswer {
    let body: JSONObject = [
      "lines": .array(
        lines.map {
          .object([
            "n": .integer(Int64($0.n)), "at": .integer(Int64($0.at)),
            "who": .string($0.who.rawValue), "text": .string($0.text),
          ])
        })
    ]
    return try await say("POST /meetings/\(id)/lines", body)
  }

  public func endMeeting(_ id: MeetingId, at end: Date) async throws {
    let _: MeetingAnswer = try await say("POST /meetings/\(id)/end", Workspace.ends(end))
  }

  /// What the owner wants of the notes, as a message of theirs like any other. `id`: it goes once.
  public func tell(_ words: String, in thread: ThreadId, id: UUID) async throws {
    let block = MessageBlock.text(TextBlock(text: words, inputKind: .typed))
    try await borrow { workspace, _ -> Void in
      try await workspace.send([block], in: thread, id: id)
      _ = await workspace.sent(id, within: Self.meetingPatience)
    }
  }

  /// Whether the bots still have it. Nil: they cannot be asked now.
  public func hasMeeting(_ id: MeetingId) async -> Bool? {
    do {
      _ = try await borrow { workspace, _ -> MeetingPage in
        _ = await workspace.isLive(within: Self.meetingPatience, while: { true })
        return try await workspace.meeting(id)
      }
      return true
    } catch { return (error as? DaemonError)?.isGone == true ? false : nil }
  }

  private func say<Answer: Decodable & Sendable>(
    _ route: String, _ body: JSONObject, as op: UUID = UUID()
  ) async throws -> Answer {
    try await borrow { workspace, _ -> Answer in
      let data = try await workspace.engine.now(
        Mutation(kind: .other, route: route, body: body), as: op, patience: Self.meetingPatience,
        waits: true)
      guard
        let answer: Answer = Lenient.decode(
          try JSONDecoder().decode(JSONValue.self, from: data))
      else { throw DaemonError.unreadable }
      return answer
    }
  }
}

extension DaemonError {
  /// The Mac with the bots has no such thing any more, and says so itself.
  public var isGone: Bool {
    if case .refused(let body) = self { body.code == .notFound } else { false }
  }
  /// It takes this never, however often it is asked.
  public var isRefusal: Bool {
    guard case .refused(let body) = self else { return false }
    return [.notFound, .invalidArgument, .conflict].contains(body.code)
  }
}
