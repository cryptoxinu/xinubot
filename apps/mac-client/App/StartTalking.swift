import AppIntents
import XinuFeatures

/// Opens the app at a talk and listens. The system asks for the unlock first, so nothing listens on a locked device.
struct StartTalking: AppIntent {
  static let title: LocalizedStringResource = "Start Talking"
  static let description = IntentDescription("Opens Xinu Bot and listens to what you say.")
  static let supportedModes: IntentModes = .foreground
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @MainActor func perform() async throws -> some IntentResult {
    TalkCommand.shared.start()
    return .result()
  }
}

/// The same for a live talk: the owner speaks freely and hears the answers.
struct StartLiveTalk: AppIntent {
  static let title: LocalizedStringResource = "Talk Live"
  static let description = IntentDescription(
    "Opens Xinu Bot for a talk by voice. You speak freely and hear the answers.")
  static let supportedModes: IntentModes = .foreground
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @MainActor func perform() async throws -> some IntentResult {
    TalkCommand.shared.startLive()
    return .result()
  }
}

/// Begins without any window. A second one while notes are being taken changes nothing.
struct TakeMeetingNotes: AppIntent {
  static let title: LocalizedStringResource = "Take Meeting Notes"
  static let description = IntentDescription(
    "Writes down on this Mac what is said, until you end it.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
    guard let desk = MacMeetings.desk else { return .result(dialog: "Open Xinu Bot first.") }
    do { try await desk.begin() } catch .busy {
      return .result(dialog: "I take notes already.")
    } catch { return .result(dialog: "\(MeetingDesk.words(error))") }
    return .result(dialog: "I take notes. Tell the people there.")
  }
}

struct EndMeetingNotes: AppIntent {
  static let title: LocalizedStringResource = "End Meeting Notes"
  static let description = IntentDescription("Stops listening. Your bot then writes the notes.")

  @MainActor func perform() async throws -> some IntentResult {
    await MacMeetings.desk?.end()
    return .result()
  }
}

struct TalkShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartTalking(), phrases: ["Start talking in \(.applicationName)"],
      shortTitle: "Start Talking", systemImageName: "mic")
    AppShortcut(
      intent: StartLiveTalk(),
      phrases: ["Talk live in \(.applicationName)", "Talk to \(.applicationName)"],
      shortTitle: "Talk Live", systemImageName: "waveform")
    AppShortcut(
      intent: TakeMeetingNotes(), phrases: ["Take meeting notes with \(.applicationName)"],
      shortTitle: "Meeting Notes", systemImageName: "record.circle")
    AppShortcut(
      intent: EndMeetingNotes(), phrases: ["End meeting notes with \(.applicationName)"],
      shortTitle: "End Meeting Notes", systemImageName: "stop.circle")
  }
}
