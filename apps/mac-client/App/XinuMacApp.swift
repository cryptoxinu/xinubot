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
  private var desk: Desk { delegate.window }
  private var presence: MacPresence { delegate.presence }

  var body: some Scene {
    Window(Self.title, id: "main") {
      MacRoot(delegate: delegate)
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
    .commands {
      MacCommands(desk: desk, own: presence.own, meetings: presence.meetings)
    }
    Window("Today", id: "today-connections") {
      if DayServices.enabled, let workspace = presence.around.open?.workspace, !workspace.isTryOut {
        TodayChoices(day: MacDay(device: workspace.deviceId)).id(workspace.deviceId)
      } else {
        Text("Open Xinu Bot to choose your lists.").padding()
      }
    }.windowResizability(.contentSize).defaultLaunchBehavior(.suppressed).restorationBehavior(
      .disabled)
    Window(KeySheet.title, id: KeySheet.window) {
      KeySheet(
        desk: desk, options: presence.around.options, isOpen: presence.around.open != nil)
    }
    .windowResizability(.contentSize)
    .defaultLaunchBehavior(.suppressed)
    .restorationBehavior(.disabled)
    // The menu Help has it, and a second way in the menu Window would say the same.
    .commandsRemoved()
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
  let delegate: MacDelegate
  @Environment(\.openWindow) private var openWindow
  private var client: Client { delegate.client }
  private var desk: Desk { delegate.window }
  private var presence: MacPresence { delegate.presence }

  var body: some View {
    #if DEBUG
      if let start = DemoStart.asked { DemoRoot(start: start, delegate: delegate) } else { app }
    #else
      app
    #endif
  }

  /// A Mac shows a code and scans none, so there is no camera.
  private var app: some View {
    AppView(client: client, scanner: CodeScanner { _ in EmptyView() }, desk: desk)
      .environment(\.openKeptWindow, { [presence] in presence.kept.open($0) })
      .environment(\.macOptions, presence.around.options)
      .environment(\.macFileChoices, MacFiles.controls(delegate.files))
      .environment(\.workJournal, { [delegate] in AnyView(JournalCard(journal: delegate.journal)) })
      .environment(\.saidHere, { [presence] in presence.said($0) })
      .environment(\.talkGear, .mac)
      .environment(\.meetingDesk, presence.meetings)
      .environment(\.wakeDesk, presence.wake)
      .environment(\.takesFile, { [presence] in presence.take(files: [$0]) })
      .onAppear {
        presence.mainWindow { [openWindow] in openWindow(id: "main") }
        presence.kept.start(client: client, desk: desk) { [presence] in presence.showMain() }
      }
  }
}
