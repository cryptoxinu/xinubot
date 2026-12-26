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

/// What each row is called: what is to be done, or that it is.
struct SetUpWords {
  let title: String
  let symbol: String

  init(_ row: SetupRow) {
    let isDone = row.state == .done
    // By the word on the wire: a daemon can have rows that this app has no name for yet.
    (title, symbol) =
      switch row.name.rawValue {
      case "host": (isDone ? "Your Mac is ready" : "Get your Mac ready", "display")
      case "pair": (isDone ? "This device is paired" : "Pair this device", "iphone")
      case "limits": ("What it may cost", "dollarsign.circle")
      case "model_key": ("Who thinks for your bots", "brain")
      case "ask": ("Your first question", "bubble.left")
      case "access": ("What your bots may do", "hand.raised")
      case "permissions": ("What macOS allows", "lock.shield")
      case "backup": ("A backup", "externaldrive")
      case "accounts": ("Your accounts", "person.crop.circle")
      case "voices": ("How you write", "text.quote")
      case let name: (name.replacing("_", with: " ").firstUpper, "circle")
      }
  }
}
