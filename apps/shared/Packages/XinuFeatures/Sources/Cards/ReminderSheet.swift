import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// Another text or time for one reminder. The rest is changed by saying so to the bot.
public enum ReminderSurface: Surface {
  public static let id = "reminder"

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    ReminderScreen(
      ReminderEdit(
        stage: context.stage, route: parameters["route"] ?? "",
        firing: parameters["firing"] ?? "", text: parameters["text"] ?? ""))
  }
}

/// What the owner changes on one reminder, and how it goes to the Mac.
@MainActor @Observable
final class ReminderEdit {
  static let longestText = 500
  static let longestTime = 200

  var text: String
  var date = Date().addingTimeInterval(3600)
  var newTime = false
  /// The time as the owner says it, such as "tomorrow at nine". It counts instead of the date above it.
  var said = ""
  private(set) var isSending = false
  /// Why the words did not become a time.
  private(set) var problem: String?
  /// What the Mac made of the words, while it asks whether something else was meant.
  private(set) var heard: ReminderAnswer?

  @ObservationIgnored let stage: Stage
  @ObservationIgnored private let route: String
  @ObservationIgnored private let firing: String
  @ObservationIgnored private let textBefore: String

  init(stage: Stage, route: String, firing: String, text: String) {
    self.stage = stage
    self.route = route
    self.firing = firing
    self.textBefore = text
    self.text = text
  }

  /// One that the day shows ahead of its time. It has no card yet, and no firing.
  var hasNotCome: Bool { firing.isEmpty }
  /// Only the Mac reads words, so a time in words cannot wait for it.
  var canSay: Bool { stage.host.link.isLive }
  var saysTime: Bool { newTime && canSay && !time.isEmpty }
  var canSave: Bool {
    !isSending && !words.isEmpty && words.count <= Self.longestText
      && time.count <= Self.longestTime
  }

  private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var time: String { said.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var undo: Mutation { asks(["state": .string("undo")]) }

  func save() async {
    if saysTime { return await say() }
    stage.surface = nil
    await stage.perform(.queue(change), card: nil)
  }

  func remove() async {
    stage.surface = nil
    let gone = asks(["state": .string("remove")])
    await stage.perform(.queue(gone), card: nil)
    await stage.say(DoneLine("The reminder is removed.", undo: undo), whenHeard: gone)
  }

  /// The one tap to what may have been meant instead.
  func takeOther() async {
    guard let other = heard?.other,
      let bytes = try? JSONEncoder().encode(other.change),
      let change = try? JSONDecoder().decode(JSONValue.self, from: bytes)
    else { return }
    guard let answer = await send(["state": .string("change"), "change": change]) else { return }
    end(answer)
  }

  func keepIt() { if let heard { end(heard) } }

  /// The time first: when its words are not understood, nothing was changed yet.
  private func say() async {
    let state = hasNotCome ? "change" : "snooze"
    guard let answer = await send(["state": .string(state), "words": .string(time)]) else {
      return
    }
    if words != textBefore {
      await stage.perform(
        .queue(asks(["state": .string("edit"), "text": .string(words)])), card: nil)
    }
    if answer.other == nil { end(answer) } else { heard = answer }
  }

  private func end(_ answer: ReminderAnswer) {
    stage.surface = nil
    stage.done = DoneLine(answer.line, undo: undo)
  }

  private func send(_ fields: JSONObject) async -> ReminderAnswer? {
    guard !isSending else { return nil }
    isSending = true
    defer { isSending = false }
    problem = nil
    do {
      let answer = try await stage.host.now(asks(fields))
      return try answer.read(ReminderAnswer.self)
    } catch is CancellationError {
    } catch DaemonError.refused(let body) where body.details?["reason"] == .string("not_read") {
      problem = "That time was not understood. Try “tomorrow at 9:00”, or choose it above."
    } catch { problem = Words.problem(error) }
    return nil
  }

  private func asks(_ fields: JSONObject) -> Mutation {
    var fields = fields
    if !hasNotCome { fields["firingId"] = .string(firing) }
    return Mutation(kind: .other, route: route, body: fields)
  }

  private var change: Mutation {
    var fields: JSONObject = ["state": .string("edit"), "text": .string(words)]
    if newTime {
      fields["at"] = .string(Self.local(date, in: .current))
      fields["tz"] = .string(TimeZone.current.identifier)
    }
    return asks(fields)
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

struct ReminderScreen: View {
  @State private var edit: ReminderEdit

  init(_ edit: ReminderEdit) { _edit = State(initialValue: edit) }

  var body: some View {
    if let heard = edit.heard, let other = heard.other {
      asked(heard.line, other.label)
    } else {
      fields
    }
  }

  private var fields: some View {
    AskSheet(alignment: .leading) {
      Text("Change the reminder").titleLetters().accessibilityAddTraits(.isHeader)
      TextField("What to remind you of", text: $edit.text, axis: .vertical).entryLook()
        .accessibilityIdentifier("reminder.text")
      if edit.newTime {
        time
      } else {
        QuietAction(to: Text("Another time"), id: "reminder.other_time") { edit.newTime = true }
          .frame(minHeight: Size.touch)
      }
      if edit.hasNotCome, !edit.stage.host.link.isLive {
        Text("Until your Mac hears of this, it still comes as it was.")
          .font(Letters.small).foregroundStyle(Tint.text2)
      }
    } buttons: {
      Pill("Save", size: .large, id: "reminder.save") { Task { await edit.save() } }
        .disabled(!edit.canSave)
      if edit.hasNotCome {
        SheetWord("Remove it", .danger, id: "reminder.remove") { Task { await edit.remove() } }
      }
      SheetWord("Not now", id: "reminder.cancel") { edit.stage.surface = nil }
    }
  }

  @ViewBuilder private var time: some View {
    DatePicker("When", selection: $edit.date, in: Date()...).font(Letters.message)
      .disabled(edit.saysTime).accessibilityIdentifier("reminder.time")
    if edit.canSay {
      TextField("Or say it: tomorrow at nine", text: $edit.said).entryLook()
        .accessibilityIdentifier("reminder.words")
    }
    if let problem = edit.problem {
      Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("reminder.problem")
    }
  }

  /// The words could mean two times. The Mac took the likelier one, and the other is one tap away.
  private func asked(_ line: String, _ other: String) -> some View {
    AskSheet(alignment: .leading) {
      Text("Is this right?").titleLetters().accessibilityAddTraits(.isHeader)
      Text(verbatim: line).exactly().font(Letters.message)
        .accessibilityIdentifier("reminder.heard")
      if let problem = edit.problem {
        Text(verbatim: problem).font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("reminder.problem")
      }
    } buttons: {
      Pill("Yes", size: .large, id: "reminder.keep") { edit.keepIt() }
        .disabled(edit.isSending)
      SheetWord("\(other)", id: "reminder.other") { Task { await edit.takeOther() } }
        .disabled(edit.isSending)
    }
  }
}
