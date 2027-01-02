import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Lets a talk sleep until a day.
enum SleepSurface: Surface {
  nonisolated static let id = "talk.sleep"

  static func route(_ thread: ThreadRecord) -> SurfaceRoute {
    var parameters = ["thread": thread.id]
    if thread.pinnedAt != nil { parameters["pinned"] = "yes" }
    return SurfaceRoute(surface: id, parameters: parameters)
  }

  static func screen(_ parameters: [String: String], _ context: SurfaceContext) -> some View {
    SleepSheet(
      stage: context.stage, thread: parameters["thread"] ?? "",
      isPinned: parameters["pinned"] != nil)
  }
}

struct SleepSheet: View {
  let stage: Stage
  let thread: ThreadId
  let isPinned: Bool
  @State private var date = Self.day(after: 1)
  @State private var problem: String?
  @State private var isSending = false

  var body: some View {
    AskSheet(alignment: .leading) {
      Text("Let this talk sleep").titleLetters().accessibilityAddTraits(.isHeader)
      Text(
        "It comes back at 8 in the morning, or as soon as you write in it. What needs you still shows under “Needs you”."
      )
      .font(Letters.second).foregroundStyle(Tint.text2)
      Abreast(alignment: .center, spacing: Space.m) {
        choice("Tomorrow", 1)
        choice("In a week", 7)
        choice("In 30 days", 30)
      }
      DatePicker(
        "Until", selection: $date, in: Self.day(after: 1)..., displayedComponents: .date
      )
      .font(Letters.message).frame(minHeight: Size.touch)
      .accessibilityIdentifier("sleep.day")
      if let problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("sleep.problem")
      }
    } buttons: {
      Pill("Let it sleep", size: .large, id: "sleep.save") { Task { await save() } }
        .disabled(isSending)
      SheetWord("Cancel", id: "sleep.cancel") { stage.surface = nil }
    }
  }

  private func choice(_ words: LocalizedStringKey, _ days: Int) -> some View {
    let day = Self.day(after: days)
    let isChosen = Calendar.current.isDate(day, inSameDayAs: date)
    return Pill(
      words, symbol: isChosen ? "checkmark" : nil, .pale, size: .small, id: "sleep.\(days)"
    ) { date = day }
    .accessibilityAddTraits(isChosen ? .isSelected : [])
  }

  private static func day(after days: Int) -> Date {
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: Date())
    return calendar.date(byAdding: .day, value: days, to: today) ?? today
  }

  private func save() async {
    isSending = true
    defer { isSending = false }
    let move = TalkShelf.Move.sleep(until: TalkShelf.day(date))
    do { _ = try await stage.host.now(TalkShelf.mutation(move, thread)) } catch {
      // Over the page nobody would see the message of the page.
      problem = TalkShelf.problem(error)
      return
    }
    stage.surface = nil
    stage.done = DoneLine(
      TalkShelf.words(move), undo: TalkShelf.backInList(thread, isPinned: isPinned))
  }
}
