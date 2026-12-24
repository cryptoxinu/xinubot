import SwiftUI
import VaultKit

@main struct E15App: App {
  @State private var results = Results()

  var body: some Scene {
    WindowGroup {
      Home().environment(results)
    }
  }
}

enum Question: String, CaseIterable, Identifiable {
  case q1, q2, q3, q4, q6, q7, q9
  var id: String { rawValue }

  var title: String {
    switch self {
    case .q1: "Q1  The host key"
    case .q2: "Q2  One gesture"
    case .q3: "Q3  500 items again"
    case .q4: "Q4  Is the reader here?"
    case .q6: "Q6  Pictures of a value"
    case .q7: "Q7  The pasteboard"
    case .q9: "Q9  Reading a paper"
    }
  }

  @MainActor @ViewBuilder var screen: some View {
    switch self {
    case .q1: HostKeyScreen()
    case .q2: GestureScreen()
    case .q3: AgainScreen()
    case .q4: ReaderScreen()
    case .q6: PictureScreen()
    case .q7: PasteScreen()
    case .q9: PaperScreen()
    }
  }
}

struct Home: View {
  @Environment(Results.self) private var results
  /// `--screen q6` opens one screen at once, for a test run.
  @State private var path: [Question] = {
    let args = CommandLine.arguments
    guard let at = args.firstIndex(of: "--screen"), args.indices.contains(at + 1) else { return [] }
    return Question(rawValue: args[at + 1]).map { [$0] } ?? []
  }()

  var body: some View {
    NavigationStack(path: $path) {
      List {
        Section {
          ForEach(Question.allCases) { q in
            NavigationLink(value: q) {
              LabeledContent(q.title) {
                if results.has(q) { Image(systemName: "checkmark").accessibilityLabel("Has a result") }
              }
            }
          }
        } footer: {
          Text("Every value in this app is made up. The steps are in OWNER-STEPS.md.")
        }
        Section {
          ShareLink("Send the results", item: results.text)
          Button("Remove the keys and results", role: .destructive) {
            KeyStore.removeAll()
            results.clear()
          }
        }
      }
      .navigationTitle("E15")
      .navigationDestination(for: Question.self) { q in
        q.screen.navigationTitle(q.title)
          #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
          #endif
      }
    }
    #if os(macOS)
      .frame(minWidth: 460, minHeight: 620)
    #endif
  }
}

/// What a screen found, as lines without any value. Kept over a restart, since Q1 needs one.
@MainActor @Observable final class Results {
  private static let key = "e15.results"
  private(set) var lines: [String] = UserDefaults.standard.stringArray(forKey: Results.key) ?? []

  var text: String {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    #if os(iOS)
      let system = "iOS"
    #else
      let system = "macOS"
    #endif
    return (["E15 on \(system) \(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"] + lines).joined(separator: "\n")
  }

  func add(_ q: Question, _ line: String) {
    lines.append("\(q.rawValue.uppercased())  \(line)")
    UserDefaults.standard.set(lines, forKey: Results.key)
    if CommandLine.arguments.contains("--print") { print("E15RESULT \(lines.last ?? "")") }
  }

  func has(_ q: Question) -> Bool { lines.contains { $0.hasPrefix(q.rawValue.uppercased()) } }
  func of(_ q: Question) -> [String] { lines.filter { $0.hasPrefix(q.rawValue.uppercased()) } }

  func clear() {
    lines = []
    UserDefaults.standard.removeObject(forKey: Results.key)
  }
}

struct ResultLines: View {
  @Environment(Results.self) private var results
  let q: Question

  var body: some View {
    let lines = results.of(q)
    if !lines.isEmpty {
      Section("Result") { ForEach(Array(lines.enumerated()), id: \.offset) { Text($0.element).font(.footnote.monospaced()) } }
    }
  }
}

func words(_ error: Error) -> String {
  let e = error as NSError
  return "\(e.domain) \(e.code)"
}
