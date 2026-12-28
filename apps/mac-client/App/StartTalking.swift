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

struct TalkShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: StartTalking(), phrases: ["Start talking in \(.applicationName)"],
      shortTitle: "Start Talking", systemImageName: "mic")
    AppShortcut(
      intent: StartLiveTalk(),
      phrases: ["Talk live in \(.applicationName)", "Talk to \(.applicationName)"],
      shortTitle: "Talk Live", systemImageName: "waveform")
  }
}
