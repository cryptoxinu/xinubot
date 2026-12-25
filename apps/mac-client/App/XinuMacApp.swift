import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuFeatures

/// The owner's app for the Mac, with one window.
@main
struct XinuMacApp: App {
  static let title = "Xinu Bot"

  @NSApplicationDelegateAdaptor private var delegate: MacDelegate
  @State private var desk = Desk()

  var body: some Scene {
    Window(Self.title, id: "main") {
      MacRoot(desk: desk)
        .frame(
          minWidth: Size.Mac.smallestWindow.width, minHeight: Size.Mac.smallestWindow.height
        )
        .background(WindowSetup(hidesButtons: desk.isTakenOver))
        .background(PlusKey())
    }
    .windowStyle(.hiddenTitleBar)
    .windowResizability(.contentMinSize)
    .defaultSize(Size.Mac.window)
    .commands { MacCommands(desk: desk) }
  }
}

/// Many keyboards have the plus above the equals sign. "Bigger" works there without the shift key too, as in Safari.
private struct PlusKey: View {
  var body: some View {
    Button("") { TextSize.shared.grow() }
      .keyboardShortcut("=").buttonStyle(.plain).frame(width: 0, height: 0).opacity(0)
      .accessibilityHidden(true)
  }
}

/// The app itself once it is paired. Lane L35a brings the pairing, the keys behind Touch ID and the sealed store, and
/// makes the client of them with `Platform.mac(keys:mirror:)`. Until then a release build says so.
private struct MacRoot: View {
  let desk: Desk

  var body: some View {
    #if DEBUG
      if let start = DemoStart.asked { DemoRoot(start: start, desk: desk) } else { UnpairedPage() }
    #else
      UnpairedPage()
    #endif
  }
}

private struct UnpairedPage: View {
  var body: some View {
    Hero(
      .app, title: Text("This Mac is not paired yet"),
      line: Text(
        "Pairing a Mac comes with one of the next versions. Your iPhone has all your bots.")
    )
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .background(Tint.canvas.ignoresSafeArea())
  }
}
