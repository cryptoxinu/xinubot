#if DEBUG
  import Foundation
  import XinuProtocol

  /// Invented routines, one for each way in which one can stand.
  extension Samples {
    /// As `automation.json` has it: with every field that the sentence can say.
    static func routine(_ slug: Slug = "shop", name: String = "The shop") -> JSONObject {
      [
        "name": .string(name), "slug": .string(slug),
        "prompt": .string("Look whether the lamp is in the shop again, and tell me its price."),
        "why": .string("It writes a short piece about the day, and each day is another."),
        "trigger": .object([
          "kind": .string("cron"), "expr": .string("30 7 * * 1-5"), "tz": .string("Europe/Berlin"),
        ]),
        "gate": .object([
          "language": .string("sh"), "source": .string("echo '{\"result\":\"nothing\"}'"),
        ]),
        "delivery": .object(["space": .string("personal"), "notify": .string("push")]),
        "tools": .array([.string("web.fetch"), .string("notes.write")]),
        "budget": .object(["perRunMicro": .integer(50_000), "perDayMicro": .integer(250_000)]),
        "model": .string("background"), "missed": .string("run_once"),
        "priority": .string("high"), "stopAfterResults": .integer(3),
        "expiresAt": .integer(1_830_000_000_000), "provenance": .string("user"),
      ]
    }

    static let routineCost = CostLine(
      form: .check, runsPerMonth: 21, modelRunsPerMonthMax: 21, monthMicroMax: 1_050_000,
      words: "About 21 times a month, at most $1.05.")

    /// Who thinks for them: first one far away, and one on the Mac when that does not answer.
    static let minds = [
      AutomationModel(name: "Cumulus 2", isCloud: true),
      AutomationModel(name: "Pebble", isCloud: false),
    ]

    static func routineSheet(
      _ slug: Slug, name: String, version: Int = 1, digest: Character = "a",
      when: String = "every weekday at 07:30, Berlin time"
    ) -> AutomationSheet {
      var sheet = AutomationSheet(
        ref: AutomationRef(
          bot: "poppy", slug: slug, version: version, digest: String(repeating: digest, count: 64)),
        automation: routine(slug, name: name), cost: routineCost, when: when, next: [],
        addresses: [], text: "\(name) (poppy/\(slug))\n\nRuns: \(when)\nSpace: personal\n")
      sheet.models = minds
      return sheet
    }

    /// One that is on and calm.
    static func routineView(_ slug: Slug, name: String, now: Date = .now) -> AutomationView {
      var view = AutomationView(
        bot: "poppy", slug: slug, name: name, space: "personal", version: 1, approvedVersion: 1,
        enabled: true, holds: [], provenance: "user", priority: "normal", notify: "push",
        form: .check, cost: routineCost, when: "every weekday at 07:30, Berlin time",
        next: [(now + 3600).millis], unread: 0, threadId: "thr_shop",
        last: AutomationLast(at: (now - 7200).millis, state: "done"))
      view.models = minds
      return view
    }

    static func held(
      _ view: AutomationView, _ causes: [String], said: [String]? = nil
    ) -> AutomationView {
      var view = view
      view.holds = causes.map { AutomationHold(cause: $0, since: 0) }
      (view.holdWords, view.next) = (said, [])
      return view
    }

    /// One that writes to somebody each time: to one of them without a question.
    static func report(now: Date = .now) -> AutomationView {
      var report = routineView("report", name: "Friday report", now: now)
      report.acts = [
        AutomationAct(words: "Write to dana@firm.example from Work", asks: false),
        AutomationAct(words: "Write to kim@other.example from Work", asks: true),
      ]
      return report
    }

    static func routines(now: Date = .now) -> AutomationsAnswer {
      var fresh = routineView("letters", name: "Letters that wait", now: now)
      (fresh.approvedVersion, fresh.enabled, fresh.next, fresh.last) = (nil, false, [], nil)
      fresh.waiting = routineSheet("letters", name: fresh.name)

      var changed = routineView("news", name: "News of the garden club", now: now)
      changed.next = []
      changed.again = routineSheet("news", name: changed.name, digest: "b")

      var better = routineView("shop", name: "The shop", now: now)
      (better.version, better.priority) = (2, "high")
      better.waiting = routineSheet("shop", name: better.name, version: 2, digest: "c")

      var stuck = held(
        routineView("rent", name: "Rent and bills", now: now), ["account:acc_1", "budget"])
      stuck.last = AutomationLast(at: (now - 90_000).millis, state: "failed")
      stuck.again = routineSheet("rent", name: stuck.name, digest: "d")

      var paused = held(routineView("sport", name: "Sport on Sunday", now: now), ["owner"])
      paused.again = routineSheet("sport", name: paused.name, digest: "e")

      var off = routineView("week-ahead", name: "The week ahead", now: now)
      (off.approvedVersion, off.enabled, off.next, off.last) = (nil, false, [], nil)
      off.again = routineSheet("week-ahead", name: off.name, digest: "f")

      return AutomationsAnswer(automations: [
        fresh, changed, better, stuck, paused, off,
        held(routineView("birds", name: "Birds at the feeder", now: now), ["unread"]),
        routineView("plants", name: "Water the plants", now: now),
      ])
    }
  }
#endif
