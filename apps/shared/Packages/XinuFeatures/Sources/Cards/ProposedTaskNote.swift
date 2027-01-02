import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// A way of doing something that a bot would like to keep, as the note that the owner reads: what is new in it, whose words
/// it is made of and what comes with it. The names of files stand in the exact text alone, below everything else.
struct ProposedTaskNote: View {
  let task: ProposedTask
  let diff: String
  /// Also the lines that stay as they are, the example and, where the note is not all of it, the exact text.
  var isWhole = true

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      VStack(alignment: .leading, spacing: Space.xs) {
        Text(MarkedText.attributed(task.title)).exactly().font(Letters.second.semibold)
          .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in Line(line: line) }
      }
      ForEach(Array(ProposedTaskWords.notes(task).enumerated()), id: \.offset) { _, note in
        NoteLine(symbol: note.symbol, text: note.text)
      }
      if isWhole {
        if let example = task.example {
          FieldLine("For example", example.given)
          FieldLine("Then", example.expected)
        }
        if ProposedTaskWords.needsExactText(task) { WholeChange(text: diff) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var lines: [ProposedLine] { isWhole ? task.text : ProposedTaskWords.news(task) }

  private struct Line: View {
    let line: ProposedLine

    var body: some View {
      let isGone = line.mark == .gone
      Text(MarkedText.attributed(line.text.isEmpty ? " " : line.text)).exactly()
        .font(Letters.second).strikethrough(isGone)
        .foregroundStyle(isGone ? Tint.danger : Tint.ink)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, line.mark == nil ? 0 : Space.s).padding(.vertical, Space.hair)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(line.mark == nil ? .clear : isGone ? Tint.dangerSoft : Tint.fillSoft)
        .accessibilityLabel(
          line.mark == nil
            ? Text(line.text) : Text("\(Text(isGone ? "Removed" : "Added")): \(line.text)"))
    }
  }
}

enum ProposedTaskWords {
  struct Note {
    let symbol: String
    let text: Text
    /// What it is about, for a test.
    let id: String
  }

  /// Both buttons say what holds after them.
  static func answers(_ task: ProposedTask) -> (
    yes: LocalizedStringResource, no: LocalizedStringResource
  ) {
    switch task.becomes {
    case .changed: ("Use the new way", "Leave as it was")
    case .off: ("Stop using it", "Keep using it")
    default: ("Keep", "Decline")
    }
  }

  /// All that is not as it was. Nobody says yes to a change that they did not see, so none of it is ever left out.
  static func news(_ task: ProposedTask) -> [ProposedLine] {
    task.becomes == .changed ? task.text.filter { $0.mark != nil } : task.text
  }

  /// There is more to open than what `news` shows.
  static func hasMore(_ task: ProposedTask) -> Bool {
    news(task).count < task.text.count || task.example != nil || needsExactText(task)
  }

  /// A program is read as it is, and so is a text that is too long for the note.
  static func needsExactText(_ task: ProposedTask) -> Bool {
    task.isCut == true || !(task.programs ?? []).isEmpty
  }

  static func notes(_ task: ProposedTask) -> [Note] {
    var all: [Note] = []
    if let from = task.pasted, !from.isEmpty {
      let places = Text(MarkedText.attributed(from.joined(separator: ", "))).exactly()
      all.append(
        Note(
          symbol: "exclamationmark.triangle",
          text: Text("Some of these words come from \(places), not from the bot"), id: "from"))
    }
    if task.sharedBy == .all {
      all.append(
        Note(symbol: "person.2", text: Text("This would hold for all your bots"), id: "all"))
    }
    if let tools = task.wants, !tools.isEmpty {
      let names = Text(MarkedText.attributed(tools.joined(separator: ", "))).exactly()
      all.append(
        Note(
          symbol: "wrench", text: Text("It would also use \(names). Your rules hold for each use"),
          id: "wants"))
    }
    for program in task.programs ?? [] {
      let name = String(program.path.split(separator: "/").last ?? "")
      all.append(
        Note(
          symbol: "terminal",
          text: Text(
            "It comes with a small program, \(Text(MarkedText.attributed(name)).exactly()), \(Text(trial(program)))"
          ), id: "program"))
    }
    if task.isCut == true {
      all.append(
        Note(symbol: "text.append", text: Text("It is longer than what stands here"), id: "cut"))
    }
    return all
  }

  static func trial(_ program: ProposedProgram) -> LocalizedStringResource {
    switch program.trial {
    case .ended:
      program.exitCode == 0
        ? "which worked in a trial" : "which ended with an error in a trial"
    case .stopped: "which took too long in a trial and was stopped"
    case .noSandbox: "which could not be tried on your Mac"
    case .notRunnable: "which cannot be run"
    case .unknown: "which was not tried"
    }
  }
}
