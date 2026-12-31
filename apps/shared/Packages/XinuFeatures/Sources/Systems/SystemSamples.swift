#if DEBUG
  import Foundation
  import XinuProtocol

  /// Invented systems, one for each way in which one can stand.
  extension Samples {
    static func system(_ slug: Slug, _ name: String, _ purpose: String, now: Date) -> SystemView {
      SystemView(
        bot: "poppy", slug: slug, name: name, purpose: purpose, space: "personal", version: 2,
        digest: String(repeating: "a", count: 64), state: .on, health: .ok, since: now.millis,
        why: .free, inputs: ["https://example.com/prices.json"],
        steps: [
          SystemStep(
            name: "pull", when: "every weekday at 7:00", delivery: .brief, byHand: true,
            failures: 0, line: "Ran 7:00, nothing to tell", next: now.millis + 9 * 3_600_000)
        ],
        canRollBack: true, threadId: "thr_1")
    }

    static func book(_ value: String, start: String = "1000.00", days: Int = 24) -> SystemBook {
      SystemBook(
        currency: "USD", start: start, value: value, cash: "212.40",
        against: SystemAgainst(instrument: "SPY", value: "1021.75", difference: "20.45"),
        days: days,
        held: [
          SystemHolding(instrument: "AAA", quantity: "6", price: "105.10", value: "630.60"),
          SystemHolding(instrument: "BBB", quantity: "2", price: "99.60", value: "199.20"),
        ], note: "Past and paper results. Not a forecast.")
    }

    static func systems(now: Date = .now) -> SystemsAnswer {
      var picker = system(
        "stock-picker", "Stock picker",
        "Buys the cheaper of two shares with play money and says when a stop is crossed.", now: now)
      picker.book = book("1042.20")
      picker.closedBooks = [book("512.80", start: "500.00", days: 61)]
      picker.steps[0].tells = "a stop is crossed"
      picker.pages = [
        SystemPagePlace(
          name: "book", title: "The book", step: "pull", viewId: shown().id,
          writtenAt: now.millis - 3_600_000)
      ]

      var log = system(
        "running-log", "Running log", "Keeps the runs that you enter and adds them up.", now: now)
      (log.inputs, log.canRollBack) = ([], false)
      log.steps = [
        SystemStep(
          name: "log", when: "when you send its form", delivery: .none, byHand: false, failures: 0,
          line: "Ran yesterday")
      ]
      log.pages = [
        SystemPagePlace(
          name: "log", title: "Runs", step: "log", viewId: form().id,
          writtenAt: now.millis - 86_400_000)
      ]

      var failing = system(
        "morning-prices", "Morning prices",
        "Pulls the prices each morning and tells you when one is under 100.", now: now)
      failing.health = .failing
      failing.healthWords = "The last 3 runs failed: the page has no prices any more."
      failing.steps[0].failures = 3
      failing.steps[0].lastResult = .failed
      failing.steps[0].line = "Failed at 7:00"

      var paused = system("garden", "Frost watch", "Says when a night goes under zero.", now: now)
      (paused.state, paused.health) = (.paused, .paused)
      paused.healthWords = "It is paused: nothing of it runs until you let it go on."
      paused.steps[0].next = nil

      var gone = system("old-rates", "Exchange rates", "Kept the rates of a trip.", now: now)
      (gone.state, gone.health, gone.removedAt) = (.removed, .stopped, now.millis - 86_400_000)
      return SystemsAnswer(systems: [log, picker, paused, failing, gone])
    }

    static func systemRuns(for step: SystemStep? = nil, now: Date = .now) -> [SystemRun] {
      (0..<24).map { day in
        let failures = step?.failures ?? 0
        let failed = failures > 0 ? day < failures : day == 9
        return SystemRun(
          step: step?.name ?? "pull", at: now.millis - Millis(day) * 86_400_000,
          result: failed ? .failed : day % 8 == 2 ? .report : .nothing)
      }
    }

    /// A page with a form, as a step of the running log drew it.
    static func form(rev: Int = 1, digest: String = "a", asks: Bool = false) -> KitView {
      KitView(
        id: "vw_01JZ0000000000000000000002", rev: rev, title: "Runs",
        blocks: [
          .stat(StatBlock(id: "week", label: "This week", value: .text("18 km"))),
          .section(
            SectionBlock(id: "entry", title: "A new run", blocks: ["km", "note", "send"])),
          .stepper(
            StepperBlock(id: "km", label: "Distance", min: 1, max: 60, value: 5, unit: "km")),
          .field(FieldBlock(id: "note", label: "Note")),
          .button(ButtonBlock(id: "send", action: "add")),
          .list(
            ListBlock(
              id: "runs",
              rows: [
                ListRow(id: "a", title: "Tuesday", detail: "Along the river", end: .text("8 km")),
                ListRow(id: "b", title: "Sunday", detail: "With the dog", end: .text("10 km")),
              ])),
        ],
        actions: [
          Action(id: "add", label: "Add", role: .main, confirm: asks, does: Does(step: "log"))
        ],
        sources: [
          Source(
            id: "page", name: .system,
            query: ["system": .string("running-log"), "digest": .string(digest)])
        ], ready: "system")
    }
  }
#endif
