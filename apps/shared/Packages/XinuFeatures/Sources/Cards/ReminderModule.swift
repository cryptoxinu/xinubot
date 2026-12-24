import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore

/// A reminder that is due. Its text is plain text, whoever wrote it, and no answer needs a signature.
public enum ReminderModule: CardModule {
  public static let kind = CardKind.reminder

  public struct Model: Sendable {
    let body: ReminderCard
    let thread: ThreadId
    let card: CardId

    var route: String { "POST /reminders/\(body.bot)/\(body.slug)/state" }

    func answer(_ state: ReminderStateRequest.State, until: String? = nil) -> ActionEffect {
      var fields: JSONObject = [
        "state": .string(state.rawValue), "firingId": .string(body.firingId),
      ]
      if let until { fields["until"] = .string(until) }
      return .queue(
        Mutation(kind: .answer, route: route, body: fields, threadId: thread, cardId: card))
    }
  }

  public static func model(_ card: CardRecord) throws -> Model {
    guard case .reminder(let body) = card.body else { throw WrongBody() }
    return Model(body: body, thread: card.threadId, card: card.id)
  }

  public static func actions(_ model: Model, _ status: CardStatus) -> [CardAction] {
    [
      CardAction(id: "done", title: "Done", style: .main, effect: model.answer(.done)),
      CardAction(
        id: "snooze_10m", title: "In 10 minutes", effect: model.answer(.snooze, until: "10m")),
      CardAction(id: "snooze_1h", title: "In an hour", effect: model.answer(.snooze, until: "1h")),
      CardAction(
        id: "snooze_tomorrow", title: "Tomorrow", effect: model.answer(.snooze, until: "tomorrow")),
      CardAction(
        id: "edit", title: "Change",
        effect: .open(
          surface: ReminderSurface.id,
          ["route": model.route, "firing": model.body.firingId, "text": model.body.text])),
    ]
  }

  public static func row(_ model: Model, _ context: CardContext) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text(verbatim: model.body.text).font(Letters.strong).exactly()
      Text(verbatim: line(model.body, now: context.status.now)).font(Letters.note)
        .foregroundStyle(Tint.quiet)
      if let source = model.body.source, !source.isEmpty {
        NoteLine(
          symbol: "doc.text.magnifyingglass",
          text: Text("Your bot made this while it read \(MarkedText.attributed(source))"),
          tint: Tint.quiet)
      }
    }
  }

  public static func detail(_ model: Model, _ context: CardContext) -> some View {
    row(model, context)
  }

  static func line(_ body: ReminderCard, now: Date) -> String {
    let due = Words.moment(Date(millis: body.dueAt), now: now)
    let when = body.late == true ? "It was due \(due), when your Mac could not tell you" : due
    return [when, body.every].compactMap(\.self).joined(separator: " · ")
  }
}

/// Another text or time for one reminder. The rest is changed by saying so to the bot.
public enum ReminderSurface: Surface {
  public static let id = "reminder"

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    ReminderScreen(
      stage: context.stage, route: parameters["route"] ?? "",
      firing: parameters["firing"] ?? "", text: parameters["text"] ?? "")
  }
}

struct ReminderScreen: View {
  static let longestText = 500

  let stage: Stage
  let route: String
  let firing: String
  @State var text: String
  @State private var date = Date().addingTimeInterval(3600)
  @State private var newTime = false

  var body: some View {
    NavigationStack {
      List {
        TextField("What to remind you of", text: $text, axis: .vertical).font(Letters.text)
          .accessibilityIdentifier("reminder.text")
        Toggle("Another time", isOn: $newTime).accessibilityIdentifier("reminder.other_time")
        if newTime {
          DatePicker("When", selection: $date, in: Date()...)
            .accessibilityIdentifier("reminder.time")
        }
      }
      .navigationTitle("Reminder")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { stage.surface = nil }.accessibilityIdentifier("reminder.cancel")
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            let effect = ActionEffect.queue(change)
            stage.surface = nil
            Task { await stage.perform(effect, card: nil) }
          }
          .disabled(!canSave).accessibilityIdentifier("reminder.save")
        }
      }
    }
  }

  private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var canSave: Bool { !words.isEmpty && words.count <= Self.longestText }

  private var change: Mutation {
    var fields: JSONObject = [
      "state": .string("edit"), "firingId": .string(firing), "text": .string(words),
    ]
    if newTime {
      fields["at"] = .string(Self.local(date, in: .current))
      fields["tz"] = .string(TimeZone.current.identifier)
    }
    return Mutation(kind: .other, route: route, body: fields)
  }

  /// `2027-03-14T09:30`, as a clock in that zone shows it.
  static func local(_ date: Date, in zone: TimeZone) -> String {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = zone
    let part = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    return String(
      format: "%04d-%02d-%02dT%02d:%02d", part.year ?? 0, part.month ?? 0, part.day ?? 0,
      part.hour ?? 0, part.minute ?? 0)
  }
}
