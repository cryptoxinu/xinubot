import Foundation
import XinuCards
import XinuPlatform
import XinuProtocol
import XinuStore
import XinuSync

/// Done, in an hour and tomorrow on the notice of a reminder. None of them permits anything, so none is signed. The
/// phone asks to be unlocked, as what waits for the Mac is kept where a locked one cannot write.
public enum ReminderNotices: NoticeKind {
  static let title = "A reminder"
  private static let done = "done"
  /// What the route takes as the time of a snooze, for each action.
  private static let later = ["hour": "1h", "tomorrow": "tomorrow"]

  public static let category = NoticeCategory(
    id: CardKind.reminder.rawValue,
    actions: [
      .init(id: done, title: "Done", needsUnlock: true),
      .init(id: "hour", title: "In an hour", needsUnlock: true),
      .init(id: "tomorrow", title: "Tomorrow", needsUnlock: true),
    ])

  public static func mutation(_ reply: NoticeReply) -> Mutation? {
    guard let named = reply.url.flatMap({ FiringNotice($0) }) else { return nil }
    var body: JSONObject = ["firingId": .string(named.firing)]
    if reply.action == done {
      body["state"] = .string("done")
    } else if let until = later[reply.action] {
      body["state"] = .string("snooze")
      body["until"] = .string(until)
    } else {
      return nil
    }
    return Mutation(kind: .answer, route: named.route, body: body)
  }

  public static func atOnce(
    _ reply: NoticeReply, _ notifier: any Notifier, now: Date
  ) async -> [String]? {
    guard let mutation = mutation(reply), let answered = Answered(mutation, said: now) else {
      return nil
    }
    let standIn = await HeldReminders.take(
      answered,
      as: { named in
        Notice(
          id: named.id, title: reply.title ?? Notice.plainTitle,
          body: reply.body ?? Notice.plainBody, category: category.id, level: .timeSensitive,
          rings: true, url: named.url, comesOverApp: true)
      }, on: notifier, now: now)
    return standIn.map { [$0] } ?? []
  }
}
