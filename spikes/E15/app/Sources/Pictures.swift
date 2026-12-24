import SwiftUI

/// Made up, and different for each way, so that a picture says by itself which one it shows.
enum Way: String, CaseIterable, Identifiable {
  case plain = "Nothing done"
  case field = "Inside a secure text field"
  case watch = "Covered while the screen is captured"
  case leave = "Covered when the app is left"
  case window = "Window left out of sharing"
  var id: String { rawValue }

  static var here: [Way] {
    #if os(iOS)
      [.plain, .field, .watch, .leave]
    #else
      [.plain, .field, .leave, .window]
    #endif
  }

  var value: String {
    switch self {
    case .plain: "plain-1111"
    case .field: "field-2222"
    case .watch: "watch-3333"
    case .leave: "leave-4444"
    case .window: "window-5555"
    }
  }
}

/// Q6: one made-up value for each way of hiding it, and what the owner saw in each kind of picture.
struct PictureScreen: View {
  private static var kinds: [String] {
    #if os(iOS)
      ["Screenshot", "Recording", "Sharing in a call", "App switcher"]
    #else
      ["Screenshot", "Recording", "Sharing in a call", "Mission Control"]
    #endif
  }
  enum Seen: String, CaseIterable { case open = "?", hidden, shown, black = "black frame" }

  @Environment(Results.self) private var results
  @State private var seen: [String: Seen] = [:]
  #if os(macOS)
    @Environment(\.openWindow) private var openWindow
  #endif

  var body: some View {
    Form {
      Section("Values") {
        ForEach(Way.here.filter { $0 != .window }) { way in
          LabeledContent(way.rawValue) { Shown(way: way).frame(width: 130, height: 28) }
        }
        #if os(macOS)
          Button("Open the window left out of sharing") { SecretWindow.open() }
        #endif
      }
      ForEach(Self.kinds, id: \.self) { kind in
        Section(kind) {
          ForEach(Way.here) { way in
            Picker(way.rawValue, selection: Binding(get: { seen[kind + way.id] ?? .open }, set: { seen[kind + way.id] = $0 })) {
              ForEach(Seen.allCases, id: \.self) { Text($0.rawValue) }
            }
          }
        }
      }
      Button("Keep these answers") {
        for kind in Self.kinds {
          results.add(.q6, "\(kind): " + Way.here.map { "\($0.rawValue) = \((seen[kind + $0.id] ?? .open).rawValue)" }.joined(separator: "; "))
        }
      }
      ResultLines(q: .q6)
    }
    .formStyle(.grouped)
  }
}

struct Shown: View {
  let way: Way
  @Environment(\.scenePhase) private var phase
  #if os(iOS)
    @Environment(\.isSceneCaptured) private var captured
  #endif

  var body: some View {
    switch way {
    case .plain, .window: Text(way.value).monospaced()
    case .field: SecureHolder(text: way.value)
    case .leave: covered(phase != .active)
    case .watch:
      #if os(iOS)
        covered(captured)
      #else
        Text(way.value).monospaced()
      #endif
    }
  }

  @ViewBuilder private func covered(_ hide: Bool) -> some View {
    if hide { RoundedRectangle(cornerRadius: 6).fill(.gray) } else { Text(way.value).monospaced() }
  }
}

#if os(iOS)
  /// The view that a secure text field draws in is left out of pictures by the system. Not documented, so it can stop.
  struct SecureHolder: UIViewRepresentable {
    let text: String

    func makeUIView(context: Context) -> UIView {
      let field = UITextField()
      field.isSecureTextEntry = true
      let label = UILabel()
      label.text = text
      label.font = .monospacedSystemFont(ofSize: 17, weight: .regular)
      guard let canvas = field.subviews.first else {
        label.text = "not possible"
        return label
      }
      canvas.subviews.forEach { $0.removeFromSuperview() }
      canvas.addSubview(label)
      label.frame = CGRect(x: 0, y: 0, width: 130, height: 28)
      canvas.isUserInteractionEnabled = false
      context.coordinator.field = field
      return canvas
    }
    func updateUIView(_: UIView, context: Context) {}
    func makeCoordinator() -> Keeper { Keeper() }
    final class Keeper { var field: UITextField? }
  }
#else
  struct SecureHolder: View {
    let text: String
    var body: some View { SecureField("", text: .constant(text)).textFieldStyle(.plain) }
  }

  @MainActor enum SecretWindow {
    private static var window: NSWindow?

    /// Apple's page calls `NSWindow.SharingType.none` a legacy constant that macOS no longer uses. This shows what is left.
    static func open() {
      let made = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 320, height: 90), styleMask: [.titled, .closable], backing: .buffered, defer: false)
      made.title = "Left out of sharing"
      made.isReleasedWhenClosed = false
      made.sharingType = .none
      made.contentView = NSHostingView(rootView: Text(Way.window.value).font(.title2.monospaced()).padding())
      made.makeKeyAndOrderFront(nil)
      window = made
    }
  }
#endif

/// Q7: a copy that is concealed, on this device only, and gone after 60 seconds.
struct PasteScreen: View {
  private static let value = "made-up-7777"
  private static let concealed = "org.nspasteboard.ConcealedType"

  @Environment(Results.self) private var results
  @State private var copied: Date?
  @State private var there: String?

  var body: some View {
    Form {
      Section {
        Button("Copy the made-up value") { copy() }
        if let copied { TimelineView(.periodic(from: copied, by: 1)) { t in Text("\(Int(t.date.timeIntervalSince(copied))) seconds ago").monospacedDigit() } }
        Button("Is it there now?") { note("this app: \(holds() ? "there" : "gone")") }
      } footer: { Text("At 10 and at 70 seconds paste into Notes here and on the other device, then say what came.") }
      ForEach(["Notes here", "The other device", "Clipboard history"], id: \.self) { place in
        Section(place) {
          HStack {
            Button("It came") { note("\(place): came") }
            Button("Nothing came") { note("\(place): nothing") }
          }
          .buttonStyle(.bordered)
          .disabled(copied == nil)
        }
      }
      ResultLines(q: .q7)
    }
    .formStyle(.grouped)
  }

  private func note(_ what: String) {
    results.add(.q7, "\(what), \(copied.map { "\(Int(Date.now.timeIntervalSince($0))) s after" } ?? "before") the copy")
  }

  #if os(iOS)
    private func copy() {
      UIPasteboard.general.setItems(
        [["public.utf8-plain-text": Self.value, Self.concealed: Data()]],
        options: [.localOnly: true, .expirationDate: Date.now.addingTimeInterval(60)])
      copied = .now
    }
    private func holds() -> Bool { UIPasteboard.general.hasStrings }
  #else
    private func copy() {
      let board = NSPasteboard.general
      board.prepareForNewContents(with: .currentHostOnly)
      board.setString(Self.value, forType: .string)
      board.setData(Data(), forType: .init(Self.concealed))
      copied = .now
      // macOS has no expiry: the app clears it, and only what it put there itself.
      let mine = board.changeCount
      Task {
        try? await Task.sleep(for: .seconds(60))
        if board.changeCount == mine { board.clearContents() }
      }
    }
    private func holds() -> Bool { NSPasteboard.general.string(forType: .string) == Self.value }
  #endif
}
