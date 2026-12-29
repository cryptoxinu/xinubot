import Look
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
      .queue(
        ReminderModule.said(
          state, until: until, route: route, firing: body.firingId, thread: thread, card: card))
    }
  }

  /// The same from a card and from a row of the day.
  static func said(
    _ state: ReminderStateRequest.State, until: String? = nil, route: String, firing: String?,
    thread: ThreadId?, card: CardId?
  ) -> Mutation {
    var fields: JSONObject = ["state": .string(state.rawValue)]
    fields["firingId"] = firing.map(JSONValue.string)
    fields["until"] = until.map(JSONValue.string)
    return Mutation(kind: .answer, route: route, body: fields, threadId: thread, cardId: card)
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
      TileRow(
        "bell", title: Text(MarkedText.attributed(model.body.text)).exactly(),
        line: Text(verbatim: line(model.body, now: context.status.now)))
      if let source = model.body.source, !source.isEmpty {
        NoteLine(
          symbol: "doc.text.magnifyingglass",
          text: Text(
            "Your bot made this while it read \(Text(MarkedText.attributed(source)).exactly())"))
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
