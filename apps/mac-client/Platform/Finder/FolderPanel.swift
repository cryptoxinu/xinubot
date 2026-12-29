import AppKit
import XinuFeatures

extension MacFiles {
  @MainActor static func controls(_ files: MacFiles) -> MacFileChoices? {
    guard !HostApp.isHere() else { return nil }
    return MacFileChoices(
      selection: { device in try await files.selected(device)?.id },
      change: { device, on in
        guard on else { return try await files.choose([], spaces: [], device: device) }
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = true
        panel.resolvesAliases = false
        panel.directoryURL = FileManager.default.homeDirectory(forUser: NSUserName())
        panel.prompt = "Choose folders"
        guard panel.runModal() == .OK else { return nil }
        let urls = panel.urls
        guard urls.count <= 50 else { throw CocoaError(.fileReadTooLarge) }
        var spaces = [String]()
        for folder in urls {
          let alert = NSAlert()
          alert.messageText = "Which space may search this folder?"
          alert.informativeText = folder.lastPathComponent
          alert.addButton(withTitle: "Personal")
          alert.addButton(withTitle: "Work")
          alert.addButton(withTitle: "Cancel")
          switch alert.runModal() {
          case .alertFirstButtonReturn: spaces.append("personal")
          case .alertSecondButtonReturn: spaces.append("work")
          default: return nil
          }
        }
        return try await files.choose(urls, spaces: spaces, device: device)
      })
  }
}
