#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// The day of the scenes, as `GET /today` answers it.
  struct DemoToday {
    static let promise: NoticedId = "fnd_01JZ0000000000000000000094"
    let now: Date

    private func hours(_ count: Double) -> Millis { now.addingTimeInterval(count * 3600).millis }

    private func reminder(
      _ slug: Slug, _ title: String, at: Millis, why: String? = nil, came: CardId? = nil,
      in thread: ThreadId? = nil
    ) -> TodayRow {
      TodayRow(
        id: came ?? "rem:poppy/\(slug)", kind: "reminder", title: title, why: why, at: at,
        actions: came == nil ? [.open] : [.done, ._1h], more: [],
        on: TodayPlace(
          threadId: thread, cardId: came, bot: "poppy", slug: slug,
          firingId: came.map { _ in "rem:poppy/\(slug):t:1" }))
    }

    /// Nothing before tomorrow.
    var still: Today {
      Today(
        asOf: now.millis, quiet: true,
        next: reminder("r-plants", "Water the plants", at: hours(26), why: "Every week"),
        parts: [
          TodayPart(
            name: .done,
            rows: [
              TodayRow(
                id: "done", kind: "done", title: "4 pieces of work were done by themselves today",
                actions: [], more: [])
            ])
        ])
    }

    /// `card`: the reminder that came. `list`: the card with the two that a bot found, and `thread` its talk.
    func full(card: CardId, list: CardId, thread: ThreadId) -> Today {
      let found = { (item: String, title: String, why: String) in
        TodayRow(
          id: "\(list)/\(item)", kind: "card", title: title, why: why, actions: [.open, .dismiss],
          more: [.less], on: TodayPlace(threadId: thread, cardId: list, itemId: item))
      }
      return Today(
        asOf: now.millis, quiet: false,
        parts: [
          TodayPart(
            name: .needsYou,
            rows: [
              TodayRow(
                id: "inbox", kind: "inbox", title: "One thing waits for your answer",
                actions: [.open], more: [], on: TodayPlace(screen: .inbox))
            ]),
          TodayPart(
            name: .due,
            rows: [
              reminder(
                "r-dentist", "Call the dentist back", at: hours(-0.5), came: card, in: thread),
              reminder("r-bins", "Put the bins out", at: hours(0.2), why: "Every week"),
            ]),
          TodayPart(
            name: .people,
            rows: [
              TodayRow(
                id: Self.promise, kind: "promise", title: "You promised Dana the plan by Friday",
                why: "You wrote it on Monday, and no mail to Dana has gone out since.",
                at: hours(72), actions: [.draft, .done], says: ["Draft it", "Done"],
                more: [.notRight], on: TodayPlace(findId: Self.promise))
            ]),
          TodayPart(
            name: .space, space: "personal",
            rows: [
              found("coast", "The coast train is 12 EUR cheaper", "The fare you watch fell today."),
              found("parcel", "Your parcel arrives today", "The shop wrote at 7:12."),
            ]),
          TodayPart(
            name: .done,
            rows: [
              TodayRow(
                id: "activity", kind: "done",
                title: "3 things were done for you without asking today",
                actions: [.open], more: [], on: TodayPlace(screen: .activity))
            ]),
          TodayPart(
            name: .heldBack,
            rows: [
              TodayRow(
                id: "held_back", kind: "held_back", title: "2 things were held back today",
                actions: [.open], more: [], on: TodayPlace(screen: .heldBack))
            ]),
        ])
    }

    /// What bots did without asking. `card`: the message that still waits, until `until`.
    func alone(card: CardId, until: Millis, thread: ThreadId) -> [ActivityRow] {
      let row = {
        (id: String, title: String, text: String, state: ActivityRow.State, ago: Double) in
        ActivityRow(
          actionId: id, title: title, text: text, why: "You gave this bot full access.",
          state: state, at: hours(-ago), threadId: thread, bot: "poppy", space: "personal")
      }
      var waiting = row(
        Self.waits, "Mail to Mara Lind", "Friday the 14th works for us.", .waiting, 0)
      (waiting.cardId, waiting.undoUntil) = (card, until)
      return [
        waiting,
        row(
          "act_01JZ0000000000000000000096", "A change to your calendar", "“Dentist”", .confirmed,
          2),
        row(
          "act_01JZ0000000000000000000097", "Mail to Ben Castell", "Tuesday at ten is fine.",
          .unknown("unknown"), 26),
      ]
    }
    static let waits: ActionId = "act_01JZ0000000000000000000095"

    static func item(_ id: String, _ title: String, _ summary: String) -> DigestItem {
      DigestItem(
        id: id, title: title, summary: summary, source: DigestSource(kind: "card", ref: id),
        asksOwner: false, actions: [.open, .dismiss])
    }
  }

  extension DemoScenes {
    static let dentist: CardId = "crd_01JZ0000000000000000000091"
    static let findings: CardId = "crd_01JZ0000000000000000000092"
    static let goesAlone: CardId = "crd_01JZ0000000000000000000098"

    func day() async {
      await fill("quiet")
      let thread = await daemon.id("thr", at: now)
      await daemon.add(
        thread: ThreadRecord(
          id: thread, bot: "poppy", space: "personal", title: "Your day", sessionNo: 1,
          labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
          createdAt: now.millis))
      var samples = Samples(now: now)
      samples.thread = thread
      let list = DigestCard(
        title: "Found this morning",
        range: DigestRange(
          from: now.addingTimeInterval(-24 * 3600).millis, to: now.millis, gaps: []),
        leftOut: 0,
        items: [
          DemoToday.item(
            "coast", "The coast train is 12 EUR cheaper", "The fare you watch fell today."),
          DemoToday.item("parcel", "Your parcel arrives today", "The shop wrote at 7:12."),
        ])
      let reminder = ReminderCard(
        bot: "poppy", slug: "r-dentist", firingId: "rem:poppy/r-dentist:t:1",
        text: "Call the dentist back", dueAt: now.addingTimeInterval(-1800).millis)
      let today = DemoToday(now: now).full(
        card: Self.dentist, list: Self.findings, thread: thread)
      let until = now.addingTimeInterval(30).millis
      let alone = DemoToday(now: now).alone(card: Self.goesAlone, until: until, thread: thread)
      await daemon.turn { [now, samples] daemon in
        daemon.activity = alone
        for (id, body) in [
          (Self.dentist, CardRecord.Body.reminder(reminder)), (Self.findings, .digest(list)),
          (
            Self.goesAlone,
            Samples.draft(state: .prepared, action: DemoToday.waits, undoUntil: until)
          ),
        ] {
          daemon.add(card: samples.card(body, id: id, by: .engine))
        }
        daemon.heldBack = [
          HeldBackRow(
            itemId: Self.findings, kind: "result", at: now.addingTimeInterval(-3600).millis,
            threadId: thread, bot: "poppy", space: "personal", reason: .quietHours),
          HeldBackRow(
            itemId: "run_01JZ0000000000000000000093", kind: "result",
            at: now.addingTimeInterval(-7200).millis, threadId: thread, bot: "poppy",
            space: "personal", reason: .youSaidLess),
        ]
        daemon.change(today: today)
      }
    }
  }
#endif
