import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuFeatures
import XinuSync

@main
enum Start {
  @MainActor static func main() {
    RightPlace.leaveUnlessRight()
    XinuMacApp.main()
  }
}

/// The main window owns the talk and every decision to sign.
struct XinuMacApp: App {
  static let title = "Xinu Bot"

  @NSApplicationDelegateAdaptor private var delegate: MacDelegate
  @State private var desk = Desk()
  @State private var windows = KeptWindows()

  var body: some Scene {
    Window(Self.title, id: "main") {
      MacRoot(client: delegate.client, desk: desk, windows: windows)
        .frame(
          minWidth: Size.Mac.smallestWindow.width, minHeight: Size.Mac.smallestWindow.height
        )
        .background(WindowSetup(hidesButtons: desk.isTakenOver))
        .background(PlusKey())
        .onChange(of: desk.spot != nil, initial: true) { _, isThere in
          if isThere { FirstLook.isThere() }
        }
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
  let windows: KeptWindows
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    #if DEBUG
      if let start = DemoStart.asked { DemoRoot(start: start, desk: desk) } else { app }
    #else
      app
    #endif
  }

  /// A Mac shows a code and scans none, so there is no camera.
  private var app: some View {
    AppView(client: client, scanner: CodeScanner { _ in EmptyView() }, desk: desk)
      .environment(\.openKeptWindow, { [windows] in windows.open($0) })
      .onAppear {
        windows.start(client: client, desk: desk) { [openWindow] in openWindow(id: "main") }
      }
  }
}
