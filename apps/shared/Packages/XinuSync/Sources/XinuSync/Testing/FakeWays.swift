#if DEBUG
  import Foundation
  import XinuProtocol

  /// How the invented owner decides, with the answers of `daemon/src/ways/page.ts`. It works nothing out.
  public struct FakeWays: Sendable {
    public var answers: [Slug: WaysAnswer] = [:]
    /// The chat in which the first question comes. Nil: the space has none.
    public var talksIn: ThreadId?
    /// Every act that came, in order.
    public private(set) var acts: [WaysRequest] = []

    func answer(_ space: Slug) -> WaysAnswer {
      answers[space]
        ?? WaysAnswer(space: space, off: [], ways: [], weeks: [], talk: .new, past: .none)
    }

    /// What a bot no longer says, whatever is switched off.
    static func isRisk(_ way: WayRow) -> Bool { way.key.hasPrefix("risk:") }

    /// What was answered in a chat. It goes by no way of its own, so it only stays in sight as removed.
    static func isEarlier(_ way: WayRow) -> Bool {
      way.key.hasPrefix("asked:") || way.key.hasPrefix("put:")
    }

    /// Nil: the daemon refuses it.
    mutating func act(_ request: WaysRequest) -> WaysAnswer? {
      acts.append(request)
      var now = answer(request.space)
      let at = now.ways.firstIndex { $0.key == request.key } ?? -1
      switch request.act {
      case .correct:
        guard let text = request.text, !text.isEmpty, let key = request.key else { return nil }
        if at >= 0, Self.isEarlier(now.ways[at]) { return nil }
        let area = at < 0 ? WayArea.scheduling : now.ways[at].area
        let said = WayRow(
          key: key, area: area, text: text, evidence: "you said so on 2026-12-28", sure: .said,
          lastAt: now.weeks.last?.from ?? 0, removed: false)
        if at < 0 { now.ways.insert(said, at: 0) } else { now.ways[at] = said }
      case .remove:
        guard at >= 0 else { return nil }
        let way = now.ways[at]
        if !Self.isEarlier(way), way.sure == .said || Self.isRisk(way) {
          now.ways.remove(at: at)
        } else {
          now.ways[at].removed = true
        }
      case .restore:
        guard at >= 0 else { return nil }
        now.ways[at].removed = false
      case .clear: (now.ways, now.talk, now.threadId) = ([], .new, nil)
      case .area:
        guard let area = request.area, let on = request.on else { return nil }
        now.off.removeAll { $0 == area }
        if !on { now.off.append(area) }
      case .talk:
        guard let talksIn else { return nil }
        (now.talk, now.threadId) = (.open, talksIn)
      case .past: now.past = .running
      case .unknown: return nil
      }
      answers[request.space] = now
      guard !now.off.isEmpty else { return now }
      // What is off is not even read.
      var shown = now
      shown.ways.removeAll { now.off.contains($0.area) && !Self.isRisk($0) }
      return shown
    }
  }

  extension FakeWays {
    /// As the daemon would answer for an owner of some weeks. `now` is the moment of the last act.
    public static func sample(space: Slug = "personal", now: Date) -> WaysAnswer {
      func way(
        _ key: String, _ area: WayArea, _ text: String, _ evidence: String, _ sure: WayRow.Sure,
        hint: String? = nil, removed: Bool = false
      ) -> WayRow {
        WayRow(
          key: key, area: area, text: text, evidence: evidence, sure: sure, lastAt: now.millis,
          removed: removed, hint: hint)
      }
      let week = 7 * 86_400
      let counts = [
        (3, 1, 1, 0, 4, 2), (5, 2, 2, 1, 5, 2), (4, 2, 0, 0, 3, 1), (6, 3, 3, 2, 4, 1),
        (0, 0, 1, 1, 2, 0), (7, 5, 2, 1, 3, 1), (6, 5, 2, 2, 2, 0), (4, 4, 1, 1, 1, 0),
      ]
      return WaysAnswer(
        space: space, off: [.spending],
        ways: [
          way(
            "length", .scheduling, "I make meetings 25 minutes long", "you said so on 2026-12-21",
            .said),
          way(
            "start", .scheduling, "You take no meetings before 10:00.",
            "all 6 times, last on 2026-12-22", .sure),
          way(
            "day:5", .scheduling, "You take no meetings on Fridays.",
            "4 of 5 times, last on 2026-12-18", .likely),
          way(
            "speed@ent_1", .priorities, "You answer Mara Lind within the hour.",
            "9 of 10 times, last on 2026-12-22", .sure),
          way(
            "words", .tone, "You make drafts shorter.", "all 5 times, last on 2026-12-20", .sure,
            removed: true),
          way(
            "do:calendar.create", .asking, "You say yes when a bot wants to add an event.",
            "all 7 times, last on 2026-12-22", .sure,
            hint:
              "Tap “From now on” on the next card if your bots should stop asking about this."),
          way(
            "risk:no_undo.empty_the_bin", .asking,
            "You know the risk of “empty the bin”, and it is not brought up again: it cannot be undone.",
            "a bot told you on 2026-12-19", .sure),
          way(
            "asked:crd_1", .scheduling,
            "“May a call with the bank be in the lunch break?” You answered: “Yes, always”",
            "you answered on 2026-12-17", .said),
          way(
            "put:msg_1", .tone, "You put this right: “Not so formal, Mara is a friend”",
            "you wrote it on 2026-12-15", .said),
        ],
        weeks: counts.enumerated().map { index, one in
          WayWeek(
            from: (now - TimeInterval((counts.count - 1 - index) * week)).millis, sent: one.0,
            unchanged: one.1, suggested: one.2, accepted: one.3, asked: one.4, askedTwice: one.5)
        }, talk: .new, past: .new)
    }
  }

  extension FakeDaemon {
    func decided(_ query: (String) -> String?) throws -> Data {
      guard let space = query("space") else { throw refusal(.invalidArgument) }
      var answer = ways.answer(space)
      answer.ways.removeAll { answer.off.contains($0.area) && !FakeWays.isRisk($0) }
      return try json(answer)
    }

    func decide(_ request: WaysRequest) throws -> Data {
      guard let answer = ways.act(request) else {
        throw refusal(.invalidArgument)
      }
      return try json(answer)
    }
  }
#endif
