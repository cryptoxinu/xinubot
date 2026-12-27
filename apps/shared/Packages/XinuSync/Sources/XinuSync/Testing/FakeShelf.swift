#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuVerify

  /// Where a talk stands, its file, and who answers in it from a thread of their own: as `daemon/src/gateway/shelf.ts`,
  /// `talk-file.ts` and `daemon/src/bots/delegation/guests.ts`.
  extension FakeDaemon {
    func place(
      _ id: ThreadId, _ request: ThreadPlaceRequest, _ device: DeviceId
    ) throws -> ThreadAnswer {
      guard var talk = threads.first(where: { $0.id == id }) else { throw refusal(.notFound) }
      let now = now()
      guard request.place != nil || request.pinned != nil,
        (request.until != nil || request.restoreUntil != nil) == (request.place == .asleep)
      else { throw refusal(.invalidArgument) }
      let was = talk
      switch request.place {
      case .list: (talk.archivedAt, talk.asleepUntil) = (nil, nil)
      case .away:
        (talk.archivedAt, talk.asleepUntil, talk.pinnedAt) = (
          was.archivedAt ?? now.millis, nil, nil
        )
      case .asleep:
        if let restored = request.restoreUntil {
          guard request.until == nil, restored > now.millis, restored <= 253_402_300_799_999 else {
            throw refusal(.invalidArgument, ["field": .string("restoreUntil")])
          }
          (talk.archivedAt, talk.asleepUntil) = (nil, restored)
        } else {
          guard let until = Self.morning(request.until ?? ""), until > now else {
            throw refusal(.invalidArgument, ["field": .string("until")])
          }
          (talk.archivedAt, talk.asleepUntil) = (nil, until.millis)
        }
      default: break
      }
      if let isPinned = request.pinned {
        guard !isPinned || talk.archivedAt == nil else { throw refusal(.invalidArgument) }
        talk.pinnedAt = isPinned ? was.pinnedAt ?? now.millis : nil
      }
      if request.place != nil {
        for card in cards where card.threadId == id && card.state == .open {
          guard case .notice(let body) = card.body, body.code == "talk_awake" else { continue }
          resolve(card.id, by: device)
        }
      }
      if talk.archivedAt != nil, was.archivedAt == nil {
        if isAtWork(id) { throw refusal(.conflict, ["reason": .string("at_work")]) }
        let count = cards.count { $0.threadId == id && $0.state == .open }
        if count > 0 {
          throw refusal(
            .conflict, ["reason": .string("waits"), "count": .integer(Int64(count))])
        }
      }
      if talk != was { change(talk) }
      return ThreadAnswer(thread: talk)
    }

    /// Eight in the morning of `2027-01-19`.
    private static func morning(_ day: String) -> Date? {
      let parts = day.split(separator: "-").compactMap { Int($0) }
      guard parts.count == 3 else { return nil }
      return Calendar.current.date(
        from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 8))
    }

    /// Two messages in each part, so that what reads it has to ask again.
    func file(of id: ThreadId, after: Int?) throws -> ThreadFilePart {
      guard let talk = threads.first(where: { $0.id == id }) else { throw refusal(.notFound) }
      let all = messages.filter { $0.threadId == id }
      let start = after ?? 0
      let part = all.dropFirst(start).prefix(2).map { message in
        let text = message.blocks.compactMap { block -> String? in
          if case .text(let text) = block { text.text } else { nil }
        }
        let who = message.role == .owner ? "You" : message.guest ?? talk.bot
        return "**\(who)**\n\n\(text.joined(separator: "\n\n"))\n\n"
      }
      let next = start + part.count
      return ThreadFilePart(
        name: "\(talk.title).md", text: (start == 0 ? "# \(talk.title)\n\n" : "") + part.joined(),
        next: next < all.count ? next : nil)
    }

    /// One that answers in a talk from a thread of its own.
    public struct Asked: Sendable {
      public let bot: BotRecord
      public let run: RunId
    }

    /// While something is at work: who was called with @, or else the bot of the talk when it is asked beside its work.
    public func asks(_ request: MessageRequest, in thread: ThreadId) -> [Asked] {
      guard isAtWork(thread), let talk = threads.first(where: { $0.id == thread }) else {
        return []
      }
      let words = request.blocks.compactMap { block -> String? in
        if case .text(let text) = block { text.text.lowercased() } else { nil }
      }
      .joined(separator: " ")
      let called = bots.filter {
        $0.slug != talk.bot && $0.spaces.contains(talk.space)
          && words.contains("@\($0.name.lowercased())")
      }
      let own = bots.filter { $0.slug == talk.bot && request.beside == true }
      return (called.isEmpty ? own : called).map { Asked(bot: $0, run: id("run")) }
    }

    public func come(_ one: Asked, to question: MessageRecord, at time: Date? = nil) {
      let now = time ?? now()
      guard let talk = threads.first(where: { $0.id == question.threadId }) else { return }
      let isOwn = one.bot.slug == talk.bot
      let caller = bots.first { $0.slug == talk.bot }?.name ?? talk.bot
      let aside = ThreadRecord(
        id: id("thr", at: now), bot: one.bot.slug, space: talk.space,
        title: isOwn ? "A question beside the work" : "Called into a talk with \(caller)",
        sessionNo: 1, labels: talk.labels, createdAt: now.millis)
      add(thread: aside)
      run(one.run, .running, in: aside.id)
      let there =
        isOwn
        ? "You asked something beside the work in another talk. Your question and the answer stand there."
        : "You called it into another talk by its name. What you wrote stands there."
      add(
        message: MessageRecord(
          id: id("msg", at: now), threadId: aside.id, role: .peer, source: .bot,
          blocks: [.text(TextBlock(text: there))], runId: one.run, origin: .agent,
          createdAt: now.millis))
      guard !isOwn else { return }
      add(
        message: MessageRecord(
          id: id("msg", at: now), threadId: talk.id, role: .system, source: .bot,
          blocks: [.text(TextBlock(text: "\(one.bot.name) was called into this talk."))],
          runId: one.run, origin: .system, guest: one.bot.slug, asked: question.id,
          createdAt: now.millis))
    }

    /// Its answer stands in the talk, and its run ends in its own thread.
    public func answer(
      _ question: MessageRecord, _ run: RunId, _ text: String, at time: Date? = nil
    ) {
      let now = time ?? now()
      guard let aside = threads.first(where: { $0.id == thread(of: run) }) else { return }
      add(
        message: MessageRecord(
          id: id("msg", at: now), threadId: question.threadId, role: .peer, source: .bot,
          blocks: [.text(TextBlock(text: text))], runId: run, origin: .agent, guest: aside.bot,
          asked: question.id, createdAt: now.millis))
      self.run(run, .succeeded, in: aside.id)
    }
  }
#endif
