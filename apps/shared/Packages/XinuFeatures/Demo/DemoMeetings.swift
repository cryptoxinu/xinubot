#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSpeech
  import XinuSpeechTesting
  import XinuSync

  /// Two meetings of the demo: one with its notes, and one whose notes are still being written.
  enum DemoMeetings {
    static let kitchen = "mtg_kitchen"
    private static let hour: TimeInterval = 3600

    static func all(now: Date) -> FakeMeetings {
      let (kitchenAt, clubAt) = (
        now.addingTimeInterval(-26 * hour).millis, now.addingTimeInterval(-hour / 2).millis
      )
      return FakeMeetings(
        [
          MeetingRecord(
            id: kitchen, threadId: "thr_dinner", deviceId: "dev_2", bot: "poppy",
            space: "personal", title: "The kitchen, with the carpenter", state: .written,
            sound: .both, startedAt: kitchenAt, endedAt: kitchenAt + 41 * 60_000,
            lines: said.count, notes: notes(at: kitchenAt + 43 * 60_000)),
          MeetingRecord(
            id: "mtg_club", threadId: "thr_dinner", deviceId: "dev_2", bot: "poppy",
            space: "personal", title: "", state: .ended, sound: .microphone, startedAt: clubAt,
            endedAt: clubAt + 9 * 60_000, lines: 1),
        ],
        lines: [
          kitchen: said,
          "mtg_club": [MeetingLine(n: 1, at: 4_000, who: .room, text: "Shall we begin?")],
        ])
    }

    private static func notes(at time: Millis) -> MeetingNotes {
      MeetingNotes(
        at: time,
        summary:
          "You went through the drawing of the kitchen. The oven moves to the window, and the price stays as it was.",
        decisions: [
          MeetingPoint(text: "The oven goes under the window.", lines: [2, 3]),
          MeetingPoint(text: "The worktop is oak.", lines: [4]),
        ],
        tasks: [
          MeetingTask(
            text: "Send the new drawing", who: "the carpenter", due: "Friday", lines: [5]),
          MeetingTask(text: "Ask about the gas pipe", who: "you", lines: [6]),
        ],
        questions: [MeetingPoint(text: "Who takes the old oven away?", lines: [7])])
    }

    private static let said = [
      MeetingLine(n: 1, at: 3_000, who: .room, text: "So this is the drawing from last week."),
      MeetingLine(
        n: 2, at: 95_000, who: .mac, text: "The oven could go under the window, there is room."),
      MeetingLine(n: 3, at: 101_000, who: .room, text: "Yes, let us do that."),
      MeetingLine(n: 4, at: 640_000, who: .room, text: "And oak for the worktop, not stone."),
      MeetingLine(
        n: 5, at: 1_210_000, who: .mac, text: "I send you the new drawing on Friday."),
      MeetingLine(
        n: 6, at: 1_480_000, who: .room, text: "I will ask somebody about the gas pipe."),
      MeetingLine(
        n: 7, at: 2_390_000, who: .mac, text: "What we have not settled is the old oven."),
    ]
  }

  extension Demo {
    /// The notes of a meeting on a Mac that hears nothing at all.
    @MainActor public func meetings() -> MeetingDesk {
      let audio = FakeAudio()
      return MeetingDesk(
        gear: MeetingGear(
          source: FakeMeetingSource(), writer: FakeMeetingWriter(), microphone: audio,
          spool: { MeetingSpool(folder: nil, seal: NoSeal()) }, openSettings: {}),
        options: MeetingOptions(defaults: nil))
    }
  }

  private struct NoSeal: SoundSeal {
    func seal(_ data: Data) -> Data { data }
    func open(_ data: Data) -> Data { data }
  }
#endif
