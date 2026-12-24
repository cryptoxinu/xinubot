import Observation
import XinuProtocol
import XinuSync

/// How far the Mac and the bots are, as the daemon works it out at every look.
@MainActor @Observable
final class SetUpModel {
  private(set) var rows: [SetupRow] = []

  func read(from workspace: Workspace) async {
    guard let answer: SetupAnswer = try? await workspace.load("/setup") else { return }
    if rows != answer.rows { rows = answer.rows }
  }

  /// What the owner does now. Nil when nothing is left, or nothing that can be done yet.
  var next: SetupRow? { rows.first { $0.state == .next } }
  /// Until a bot answered for the first time the page opens by itself.
  var isUnfinished: Bool { rows.contains { $0.name == .ask && $0.state != .done } }
  /// The steps up to the first answer. The last of them waits for the others, and is one of them all the same.
  var left: Int { rows.count { $0.state == .next || ($0.name == .ask && $0.state != .done) } }
  /// The Mac itself is not ready, so nothing that is written would be answered.
  var isBlocked: Bool { rows.contains { $0.name == .host && $0.state != .done } }
  func isDone(_ name: SetupRow.Name) -> Bool {
    rows.contains { $0.name == name && $0.state == .done }
  }
}

/// What each row is called.
struct SetUpWords {
  let title: String
  let symbol: String

  init(_ name: SetupRow.Name) {
    (title, symbol) =
      switch name {
      case .host: ("Your Mac is ready", "display")
      case .pair: ("This device is paired", "iphone")
      case .limits: ("What it may cost", "dollarsign.circle")
      case .modelKey: ("Who thinks for your bots", "brain")
      case .ask: ("Your first question", "bubble.left")
      case .backup: ("A backup", "externaldrive")
      case .accounts: ("Your accounts", "person.crop.circle")
      case .voices: ("How you write", "text.quote")
      case .unknown(let name): (name.replacing("_", with: " ").firstUpper, "circle")
      }
  }
}
