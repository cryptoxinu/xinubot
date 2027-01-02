#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSync

  extension DemoScenes {
    static let boats: ThreadId = "thr_01JZ0000000000000000000081"
    static let menu: ThreadId = "thr_01JZ0000000000000000000082"
    static let tent: ThreadId = "thr_01JZ0000000000000000000083"
    static let gifts: ThreadId = "thr_01JZ0000000000000000000084"
    static let paint: ThreadId = "thr_01JZ0000000000000000000085"

    func shelf() async {
      await fill("quiet")
      let day = 24 * 3600.0
      await talk(Self.gifts, "Gifts for June", "Three ideas, all under 40 EUR.", 9 * day)
      await talk(Self.paint, "Paint for the hall", "The grey was the best of the four.", 30 * day) {
        $0.archivedAt = $1.addingTimeInterval(-20 * day).millis
      }
      await talk(Self.tent, "Tent for the summer", "It is cheaper after the season.", 6 * day) {
        $0.asleepUntil = $1.addingTimeInterval(12 * day).millis
      }
      await talk(
        Self.menu, "Menu for the week", "Seven evenings, two of them without meat.", 3 * day
      ) {
        $0.pinnedAt = $1.addingTimeInterval(-2 * day).millis
      }
      await work()
    }

    /// A long job, a question beside it with its answer, and a bot that was called in and still thinks.
    private func work() async {
      await talk(Self.boats, "Boats to the island", nil, 600)
      await daemon.turn { [now] daemon in
        let start = now.addingTimeInterval(-600)
        let job = daemon.id("run", at: start)
        daemon.add(
          message: Self.said(
            daemon.id("msg", at: start), "Compare every boat to the island in May.", job,
            start.millis))
        daemon.run(job, .running, in: Self.boats)
        daemon.append(
          .stepProgress(
            StepProgress(runId: job, tool: "web_search", summary: "Reading the third timetable")),
          in: Self.boats)
        let beside = MessageRequest(
          clientOpId: "op_1", blocks: [.text(TextBlock(text: "Is there still a boat tonight?"))],
          beside: true)
        for one in daemon.asks(beside, in: Self.boats) {
          let question = Self.said(
            daemon.id("msg", at: start + 200), "Is there still a boat tonight?", one.run,
            start.millis + 200_000, beside: true)
          daemon.add(message: question)
          daemon.come(one, to: question, at: start + 200)
          daemon.add(
            message: MessageRecord(
              id: daemon.id("msg", at: start + 210), threadId: Self.boats, role: .bot, source: .bot,
              blocks: [.text(TextBlock(text: "Two of the four lines are done."))], runId: job,
              origin: .agent, createdAt: start.millis + 210_000))
          daemon.answer(question, one.run, "Yes. The last one leaves at 21:40.", at: start + 230)
        }
        let call = "@Atlas which of them takes bicycles?"
        let called = MessageRequest(
          clientOpId: "op_2", blocks: [.text(TextBlock(text: call))])
        for one in daemon.asks(called, in: Self.boats) {
          let question = Self.said(
            daemon.id("msg", at: start + 400), call, one.run, start.millis + 400_000, beside: true)
          daemon.add(message: question)
          daemon.come(one, to: question, at: start + 401)
        }
      }
    }

    private static func said(
      _ id: MessageId, _ text: String, _ run: RunId, _ at: Millis, beside: Bool? = nil
    ) -> MessageRecord {
      MessageRecord(
        id: id, threadId: boats, role: .owner, source: .owner,
        blocks: [.text(TextBlock(text: text, inputKind: .typed))], runId: run, origin: .owner,
        beside: beside, createdAt: at)
    }

    private func talk(
      _ id: ThreadId, _ title: String, _ last: String?, _ ago: TimeInterval,
      _ change: @Sendable (inout ThreadRecord, Date) -> Void = { _, _ in }
    ) async {
      let start = now.addingTimeInterval(-ago)
      var record = ThreadRecord(
        id: id, bot: "poppy", space: "personal", title: title, sessionNo: 1,
        labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
        createdAt: start.millis)
      change(&record, now)
      await daemon.add(thread: record)
      guard let last else { return }
      let message = await daemon.id("msg", at: start)
      await daemon.add(
        message: MessageRecord(
          id: message, threadId: id, role: .bot, source: .bot,
          blocks: [.text(TextBlock(text: last))], origin: .agent, createdAt: start.millis))
    }
  }
#endif
