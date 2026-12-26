import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuFeatures
import XinuSync

/// The owner's app for the Mac, with one window.
@main
struct XinuMacApp: App {
  static let title = "Xinu Bot"

  @NSApplicationDelegateAdaptor private var delegate: MacDelegate
  @State private var desk = Desk()

  var body: some Scene {
    Window(Self.title, id: "main") {
      MacRoot(client: delegate.client, desk: desk)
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

private struct MacRoot: View {
  let client: Client
  let desk: Desk

  var body: some View {
    #if DEBUG
      if let start = DemoStart.asked { DemoRoot(start: start, desk: desk) } else { app }
    #else
      app
    #endif
  }

  /// A Mac shows a code and scans none, so there is no camera. Until the page with that code is there, the app says so.
  @ViewBuilder private var app: some View {
    if case .unpaired = client.phase {
      UnpairedPage()
    } else {
      AppView(client: client, scanner: CodeScanner { _ in EmptyView() }, desk: desk)
    }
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
