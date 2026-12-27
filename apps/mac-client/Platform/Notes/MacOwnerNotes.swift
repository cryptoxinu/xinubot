import AppKit
import XinuPlatform
import XinuProtocol

/// The way into Notes, apart from what is asked there.
protocol NotesApp: Sendable {
  /// Starts Notes without its window, where it does not run. False: it did not start.
  func open() async -> Bool
  /// What macOS says of this app and Notes. `asks`: it may put its question to the owner, and this waits for the answer.
  func permission(asks: Bool) async -> OSStatus
  /// One question at a time, away from the main thread.
  func answer(_ asked: NotesAsked, within: TimeInterval) async throws -> NotesAnswer
}

/// Notes on this Mac, read for one question of the daemon at a time (R-640). Without a connection that the owner has signed
/// nothing is asked, so Notes does not start and macOS puts no question.
actor MacOwnerNotes: OwnerNotes {
  /// Together less than the daemon waits (`NOTES_WAIT_MS`), so that it hears why.
  private static let forNotesToStart: Duration = .seconds(6)
  private static let forTheOwner: Duration = .seconds(16)
  private static let forNotes: TimeInterval = 12
  private static let betweenLooks: Duration = .milliseconds(250)

  private let app: any NotesApp
  private let clock: any Clock<Duration>
  /// The question of macOS stands on the screen. It is there once, however often a bot asks meanwhile.
  private var isAsking = false

  init(_ app: any NotesApp = AppleNotes(), clock: any Clock<Duration> = ContinuousClock()) {
    (self.app, self.clock) = (app, clock)
  }

  func answer(_ asked: NotesAsked) async -> NotesAnswer {
    do {
      guard await app.open() else { throw NotesFault.closed }
      try await mayAsk()
      return try await app.answer(asked, within: Self.forNotes)
    } catch {
      let fault = error as? NotesFault ?? .failed
      return NotesAnswer(askId: asked.askId, reason: fault.reason)
    }
  }

  private func mayAsk() async throws {
    var status = await app.permission(asks: false)
    // It cannot be told before Notes has started.
    for _ in 0..<Int(Self.forNotesToStart / Self.betweenLooks) where status == procNotFound {
      try await clock.sleep(for: Self.betweenLooks)
      status = await app.permission(asks: false)
    }
    if status == errAEEventWouldRequireUserConsent { status = try await askOwner() }
    if status != noErr { throw NotesFault(status: status) }
  }

  /// Waits a while for the owner. After that the question still stands there, and the next one finds what they said.
  private func askOwner() async throws -> OSStatus {
    if !isAsking {
      isAsking = true
      Task {
        _ = await app.permission(asks: true)
        isAsking = false
      }
    }
    for _ in 0..<Int(Self.forTheOwner / Self.betweenLooks) where isAsking {
      try await clock.sleep(for: Self.betweenLooks)
    }
    return isAsking
      ? OSStatus(errAEEventWouldRequireUserConsent) : await app.permission(asks: false)
  }
}

/// Apple's own app.
struct AppleNotes: NotesApp {
  /// Notes answers one after the other. Each of these waits for as long as it takes, so none is on a shared thread.
  private static let line = DispatchQueue(label: "dev.example.xinubot.notes")
  private static let question = DispatchQueue(label: "dev.example.xinubot.notes.question")

  func open() async -> Bool {
    guard NSRunningApplication.runningApplications(withBundleIdentifier: NotesEvents.app).isEmpty
    else { return true }
    guard let place = NSWorkspace.shared.urlForApplication(withBundleIdentifier: NotesEvents.app)
    else { return false }
    let how = NSWorkspace.OpenConfiguration()
    (how.activates, how.hides, how.addsToRecentItems) = (false, true, false)
    return (try? await NSWorkspace.shared.openApplication(at: place, configuration: how)) != nil
  }

  func permission(asks: Bool) async -> OSStatus {
    await withCheckedContinuation { done in
      (asks ? Self.question : Self.line).async {
        let notes = NSAppleEventDescriptor(bundleIdentifier: NotesEvents.app)
        let status = notes.aeDesc.map {
          AEDeterminePermissionToAutomateTarget($0, typeWildCard, typeWildCard, asks)
        }
        done.resume(returning: status ?? OSStatus(procNotFound))
      }
    }
  }

  func answer(_ asked: NotesAsked, within: TimeInterval) async throws -> NotesAnswer {
    try await withCheckedThrowingContinuation { done in
      Self.line.async {
        let notes = NotesEvents(deadline: Date(timeIntervalSinceNow: within))
        done.resume(with: Result { try NotesDesk(source: notes).answer(asked) })
      }
    }
  }
}
