#if DEBUG
  import Foundation
  import XinuProtocol

  /// The meetings of the fake daemon. It takes them, their lines and their end as `daemon/src/meetings` does.
  public struct FakeMeetings: Sendable {
    public var all: [MeetingRecord]
    public var lines: [MeetingId: [MeetingLine]]
    /// Those that the owner has ended elsewhere and whose Mac has not said yet that they are over.
    public var stops: Set<MeetingId> = []
    /// What a Mac has answered when it was asked to begin or to stop.
    public fileprivate(set) var said: [MeetingSaid] = []

    public init(_ all: [MeetingRecord] = [], lines: [MeetingId: [MeetingLine]] = [:]) {
      (self.all, self.lines) = (all, lines)
    }

    fileprivate func page(_ id: MeetingId) -> MeetingPage? {
      all.first { $0.id == id }.map { MeetingPage(meeting: $0, transcript: lines[id] ?? []) }
    }
    fileprivate func list(before: MeetingId?) -> MeetingsPage {
      let sorted = all.sorted { $0.startedAt > $1.startedAt }
      let rest =
        before.flatMap { id in sorted.firstIndex { $0.id == id } }
        .map { sorted.dropFirst($0 + 1) } ?? sorted[...]
      return MeetingsPage(meetings: Array(rest.prefix(50)), more: rest.count > 50)
    }
  }

  extension FakeDaemon {
    func readMeetings(_ words: [String], before: String?) throws -> Data {
      guard words.count > 1 else { return try json(meetings.list(before: before)) }
      guard let page = meetings.page(words[1]) else { throw refusal(.notFound) }
      return try json(page)
    }

    func meetingSaid(_ body: Data) throws -> Data {
      meetings.said.append(try read(MeetingSaid.self, body))
      return try json(JSONObject())
    }

    func actMeetings(_ words: [String], _ body: Data, _ device: DeviceId) throws -> Data {
      if words.count == 1 {
        let asked = try read(MeetingStart.self, body)
        // As in the schema of the route.
        guard (asked.title ?? "").unicodeScalars.count <= 200 else {
          throw refusal(.invalidArgument)
        }
        return try json(MeetingAnswer(meeting: try begin(asked, on: device)))
      }
      guard let place = meetings.all.firstIndex(where: { $0.id == words[1] }) else {
        throw refusal(.notFound)
      }
      if words.last == "end" {
        let end = try read(MeetingEnd.self, body)
        if meetings.all[place].state == .taking {
          (meetings.all[place].state, meetings.all[place].endedAt) = (.ended, end.endedAt)
          tell(meetings.all[place])
        }
        return try json(MeetingAnswer(meeting: meetings.all[place]))
      }
      let id = words[1]
      let there = Set((meetings.lines[id] ?? []).map(\.n))
      let new = try read(MeetingLines.self, body).lines.filter { !there.contains($0.n) }
      meetings.lines[id, default: []] += new
      meetings.lines[id]?.sort { $0.n < $1.n }
      meetings.all[place].lines = meetings.lines[id]?.count ?? 0
      return try json(
        MeetingLinesAnswer(
          lines: meetings.all[place].lines, state: meetings.all[place].state,
          stop: meetings.stops.contains(id) ? true : nil))
    }

    private func begin(_ asked: MeetingStart, on device: DeviceId) throws -> MeetingRecord {
      let thread: ThreadRecord
      if let id = asked.threadId {
        guard let there = threads.first(where: { $0.id == id }) else { throw refusal(.notFound) }
        thread = there
      } else {
        guard let bot = asked.bot, let space = asked.space else { throw refusal(.invalidArgument) }
        thread = ThreadRecord(
          id: id("thr"), bot: bot, space: space, title: asked.title ?? "Meeting", sessionNo: 1,
          labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
          createdAt: now().millis)
        add(thread: thread)
      }
      let meeting = MeetingRecord(
        id: id("mtg"), threadId: thread.id, deviceId: device, bot: thread.bot, space: thread.space,
        title: asked.title ?? "", state: .taking, sound: asked.sound, startedAt: asked.startedAt,
        lines: 0)
      meetings.all.append(meeting)
      tell(meeting)
      return meeting
    }

    private func tell(_ meeting: MeetingRecord) {
      append(
        .meetingChanged(MeetingChanged(meetingId: meeting.id, state: meeting.state)),
        in: meeting.threadId)
    }

    /// The owner ended it on another device.
    public func endMeeting(_ id: MeetingId) {
      guard let place = meetings.all.firstIndex(where: { $0.id == id }) else { return }
      (meetings.all[place].state, meetings.all[place].endedAt) = (.ended, now().millis)
      tell(meetings.all[place])
    }

    /// The owner deleted it for good.
    public func deleteMeeting(_ id: MeetingId) {
      meetings.all.removeAll { $0.id == id }
      meetings.lines[id] = nil
    }
  }
#endif
