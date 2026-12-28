import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuSync

private struct Told: OwnerNotes {
  func answer(_ asked: NotesAsked) async -> NotesAnswer {
    let note = FoundNote(
      id: "n1", title: asked.text ?? "", account: "a1", folder: "f1", folderName: "Notes",
      changed: 5)
    return NotesAnswer(askId: asked.askId, notes: [note])
  }
}

/// The daemon asks what is in Apple's Notes, and the Mac app answers that one question.
@MainActor @Suite(.timeLimit(.minutes(5))) struct OwnerNotesTests {
  private final class Heard: Sendable { let answers = Mutex<[JSONObject]>([]) }

  private func answers(_ told: Told?, to asked: NotesAsked) async throws -> [JSONObject] {
    let (daemon, heard) = (FakeDaemon(), Heard())
    await daemon.turn {
      $0.beside = { method, path, fields in
        guard method == "POST", path == "/notes/answers" else { return nil }
        heard.answers.withLock { $0.append(fields) }
        return Data("{}".utf8)
      }
    }
    let device = try await Device(daemon, id: "dev_01JZ0000000000000000000001", notes: told)
    _ = try await device.open()
    #expect(heard.answers.withLock { $0.isEmpty }, "nothing is said before it is asked")
    await daemon.say(LiveFrame(payload: .notesAsked(asked)))
    try await eventually("the app answers") { heard.answers.withLock { !$0.isEmpty } }
    return heard.answers.withLock { $0 }
  }

  @Test func itAnswersTheOneQuestion() async throws {
    let answers = try await answers(
      Told(), to: NotesAsked(askId: "ask-1", what: .find, text: "tent"))
    #expect(answers.count == 1)
    #expect(answers.first?["askId"] == .string("ask-1"))
    guard case .array(let notes)? = answers.first?["notes"],
      case .object(let note)? = notes.first
    else {
      Issue.record("no note came")
      return
    }
    #expect(note["title"] == .string("tent"))
  }

  /// The daemon would else wait until its time is over.
  @Test func anAppWithoutNotesSaysSoAtOnce() async throws {
    let answers = try await answers(nil, to: NotesAsked(askId: "ask-2", what: .look))
    #expect(answers == [["askId": .string("ask-2"), "reason": .string("failed")]])
  }
}
