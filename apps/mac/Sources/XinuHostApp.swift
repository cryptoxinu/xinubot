import SwiftUI

/// An empty shell. Lane L08 gives it the login item, the daemon and its window.
@main
struct XinuHostApp: App {
  static let title = "Xinu Host"

  var body: some Scene {
    MenuBarExtra(Self.title, systemImage: "server.rack") {
      Button("Quit \(Self.title)") { NSApplication.shared.terminate(nil) }
    }
  }
}
