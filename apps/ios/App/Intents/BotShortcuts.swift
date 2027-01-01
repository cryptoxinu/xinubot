import AppIntents

/// Ready in Siri, Spotlight and the action button as soon as the app is there. An app has one such list for everything.
struct BotShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    #if SURFACES
      AppShortcut(
        intent: AskBotIntent(),
        phrases: [
          "Ask \(.applicationName)",
          "Ask \(\.$bot) in \(.applicationName)",
          "Ask \(\.$bot) with \(.applicationName)",
          "Ask my bot in \(.applicationName)",
        ],
        shortTitle: "Ask a Bot", systemImageName: "bubble.left.and.text.bubble.right")
      AppShortcut(
        intent: WriteToBotIntent(),
        phrases: [
          "Write to \(\.$bot) in \(.applicationName)",
          "New message in \(.applicationName)",
        ],
        shortTitle: "Write to a Bot", systemImageName: "square.and.pencil")
    #endif
    AppShortcut(
      intent: StartTalking(), phrases: ["Start talking in \(.applicationName)"],
      shortTitle: "Start Talking", systemImageName: "mic")
    AppShortcut(
      intent: StartLiveTalk(),
      phrases: ["Talk live in \(.applicationName)", "Talk to \(.applicationName)"],
      shortTitle: "Talk Live", systemImageName: "waveform")
    AppShortcut(
      intent: SetPartIntent(on: true), phrases: ["Turn on \(\.$part) with \(.applicationName)"],
      shortTitle: "Turn On", systemImageName: "lightbulb")
    AppShortcut(
      intent: SetPartIntent(on: false), phrases: ["Turn off \(\.$part) with \(.applicationName)"],
      shortTitle: "Turn Off", systemImageName: "lightbulb.slash")
    AppShortcut(
      intent: RunSceneIntent(), phrases: ["Set \(\.$scene) with \(.applicationName)"],
      shortTitle: "Set a Scene", systemImageName: "sparkles")
    AppShortcut(
      intent: LockPartIntent(), phrases: ["Lock \(\.$part) with \(.applicationName)"],
      shortTitle: "Lock a Door", systemImageName: "lock")
  }
}
