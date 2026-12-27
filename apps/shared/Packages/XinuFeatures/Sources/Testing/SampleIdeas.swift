#if DEBUG
  import XinuProtocol

  /// Work that an invented bot could start by itself: one of each way to say when.
  extension Samples {
    public static let ideas = ReadyAnswer(
      bot: "poppy", space: "personal",
      ready: [
        ReadyAutomation(
          id: "morning-brief", title: "Morning card",
          line: "Today’s deadlines, replies and changes",
          when: ReadyWhen(kind: .time, ask: "On weekdays at", usual: "07:30"),
          about: ReadyAbout(
            kind: .text, ask: "What comes first?",
            usual: "what is due today and what waits for me"),
          cost: modelCost, on: ReadyOn(slug: "morning-brief", when: "every weekday at 07:30")),
        ReadyAutomation(
          id: "week-ahead", title: "The week ahead",
          line: "Open promises and upcoming dates",
          when: ReadyWhen(kind: .week, ask: "Every week on", usual: "17:00", day: 0),
          about: ReadyAbout(kind: .text, ask: "About what?", usual: "everything that is open"),
          cost: modelCost),
        ReadyAutomation(
          id: "birthday", title: "A birthday comes up", line: "A week before, every year",
          when: ReadyWhen(kind: .date, ask: "The birthday is on"),
          about: ReadyAbout(kind: .text, ask: "Whose?", example: "my sister"), cost: codeCost),
        ReadyAutomation(
          id: "disk-full", title: "The disk gets full",
          line: "An alert when your Mac is low on space",
          when: ReadyWhen(
            kind: .choice, ask: "When free space falls below", usual: "20",
            options: ["10", "20", "50"].map { ReadyOption(value: $0, label: "\($0) GB") }),
          cost: codeCost),
      ])
    /// Those that need a model wait for a signature under these words.
    public static let ideaTexts: [Slug: String] = [
      "morning-brief": "Morning card (poppy/morning-brief)\n\nRuns: every weekday at 07:30\n",
      "week-ahead":
        "The week ahead (poppy/week-ahead)\n\nRuns: every Sunday at 17:00\nSpace: personal\n",
    ]

    private static let modelCost = "At most 2.30 USD a month."
    private static let codeCost = "No cost."
  }
#endif
