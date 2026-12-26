import AppKit

/// The app runs from its place and only as it was signed (L35, rule 1). In any other place another program could stand
/// beside it or change it, and Xinu Host would not find it.
enum RightPlace {
  static let name = "Xinu Bot.app"
  private static let applications = "/Applications"

  /// Why this copy does not run. Nil: it does.
  static func refusal(
    path: String, info: [String: Any]?,
    isSigned: (_ path: String, _ requirement: String) -> Bool = HostDesk.isWhole
  ) -> String? {
    guard isPlace(path) else {
      return "Xinu Bot runs only from the Applications folder. Move it there and open it again."
    }
    guard
      let requirement = HostDesk.requirement(
        team: info?["XinuTeam"] as? String ?? "",
        identifier: info?["CFBundleIdentifier"] as? String ?? ""),
      isSigned(path, requirement)
    else { return "This copy of Xinu Bot does not match its signature. Install it again." }
    return nil
  }

  /// In Applications itself, or beside a second Xinu Host in a folder right below it. An app that is opened from its image
  /// or from the downloads runs somewhere else, for macOS moves it away.
  private static func isPlace(_ path: String) -> Bool {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).map(String.init)
    guard path.hasPrefix(applications + "/"), parts.last == name else { return false }
    return parts.count == 3 || (parts.count == 4 && !["", ".", ".."].contains(parts[2]))
  }

  /// Before anything of the app is there: no window, no key and no line.
  @MainActor static func leaveUnlessRight() {
    #if !DEBUG
      guard let why = Self.refusal(path: Bundle.main.bundlePath, info: Bundle.main.infoDictionary)
      else { return }
      let app = NSApplication.shared
      app.setActivationPolicy(.regular)
      app.activate()
      let alert = NSAlert()
      alert.messageText = "Xinu Bot cannot start"
      alert.informativeText = why
      alert.addButton(withTitle: "Quit")
      alert.runModal()
      exit(0)
    #endif
  }
}
