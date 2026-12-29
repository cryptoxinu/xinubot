import Foundation
import Testing
import XinuCardsTesting
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A time in words goes to the Mac, which alone reads it. What it did not understand changes nothing.
@MainActor @Suite("phone.reminder") struct ReminderSheetTests {
  private static let route = "POST /reminders/poppy/remind-1/state"
  private static let firing = "poppy/remind-1:t:1"

  private let host = HarnessHost()
  private let stage: Stage

  init() {
    stage = Stage(host: host, catalog: Catalog(registrations))
    stage.surface = SurfaceRoute(surface: ReminderSurface.id, parameters: [:])
  }

  private func sheet(_ firing: String = firing, says words: String = "") -> ReminderEdit {
    let edit = ReminderEdit(stage: stage, route: Self.route, firing: firing, text: "Call")
    edit.newTime = !words.isEmpty
    edit.said = words
    return edit
  }

  private func answer(_ line: String, other: JSONObject? = nil) -> JSONValue {
    var fields: JSONObject = [
      "bot": .string("poppy"), "slug": .string("remind-1"), "line": .string(line),
    ]
    fields["other"] = other.map(JSONValue.object)
    return .object(fields)
  }

  @Test func wordsPutADueOneOffAndSayWhatWasUnderstood() async throws {
    host.answer = answer("It comes tomorrow at 9:00.")
    await sheet(says: " tomorrow at 9:00 ").save()
    let sent = try #require(host.sentNow.first)
    #expect(sent.route == Self.route)
    #expect(
      sent.body == [
        "state": .string("snooze"), "words": .string("tomorrow at 9:00"),
        "firingId": .string(Self.firing),
      ])
    #expect(host.queued.isEmpty && stage.surface == nil)
    #expect(stage.done?.words == "It comes tomorrow at 9:00.")
    #expect(stage.done?.undo?.body["state"] == .string("undo"))
  }

  @Test func wordsMoveOneThatHasNotCome() async throws {
    host.answer = answer("It comes on Friday at 9:00.")
    await sheet("", says: "friday at 9:00").save()
    #expect(
      host.sentNow.map(\.body) == [
        ["state": .string("change"), "words": .string("friday at 9:00")]
      ])
  }

  @Test func wordsThatAreNotUnderstoodChangeNothing() async throws {
    host.refusal = DaemonError.refused(
      ErrorBody(
        code: .unsupported, message: "code does not read these words", retryable: false,
        details: ["reason": .string("not_read")]))
    let edit = sheet(says: "when the moon is up")
    edit.text = "Call again"
    await edit.save()
    #expect(edit.problem?.contains("not understood") == true)
    #expect(stage.surface != nil && stage.done == nil && stage.problem == nil)
    #expect(host.queued.isEmpty && edit.canSave)
  }

  @Test func anotherTextGoesAfterItsTime() async throws {
    host.answer = answer("It comes tomorrow at 9:00.")
    let edit = sheet(says: "tomorrow at 9:00")
    edit.text = "Call again"
    await edit.save()
    #expect(host.sentNow.count == 1)
    #expect(
      host.queued.map(\.body) == [
        [
          "state": .string("edit"), "text": .string("Call again"),
          "firingId": .string(Self.firing),
        ]
      ])
  }

  @Test func anHourThatCouldBeTwoIsAskedAbout() async throws {
    host.answer = answer(
      "It comes tomorrow at 9:00.",
      other: [
        "label": .string("21:00 instead"),
        "change": .object(["when": .object(["at": .string("2027-03-15T21:00")])]),
      ])
    let edit = sheet(says: "tomorrow at nine")
    await edit.save()
    #expect(edit.heard?.other?.label == "21:00 instead")
    #expect(stage.surface != nil && stage.done == nil)
    host.answer = answer("It comes tomorrow at 21:00.")
    await edit.takeOther()
    #expect(
      host.sentNow.last?.body == [
        "state": .string("change"), "firingId": .string(Self.firing),
        "change": .object(["when": .object(["at": .string("2027-03-15T21:00")])]),
      ])
    #expect(stage.surface == nil && stage.done?.words == "It comes tomorrow at 21:00.")
  }

  /// Without the Mac nobody reads words. The date is sent like every answer that can wait.
  @Test func withoutTheMacTheDateCounts() async throws {
    let edit = sheet(says: "tomorrow at nine")
    host.link = .noInternet
    #expect(!edit.canSay && !edit.saysTime)
    await edit.save()
    let sent = try #require(host.queued.first)
    #expect(sent.body["state"] == .string("edit") && sent.body["at"] != nil)
    #expect(sent.body["words"] == nil && host.sentNow.isEmpty)
  }
}
