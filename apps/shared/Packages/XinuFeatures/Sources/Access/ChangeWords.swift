import Look
import SwiftUI
import XinuCards

/// The text of a change of the rules, as the daemon wrote it and as it gets signed.
enum ChangeWords {
  enum Line: Equatable {
    case heading(String)
    case point(String)
    case plain(String)
    /// The setting itself, letter by letter: `thing_setting full_access: … -> …`.
    case exact(String)
  }

  /// It turns full access on, for every bot or for one, and does nothing else: each setting in it is one of that choice.
  /// Only the lines letter by letter say so, and never the sentences, in which names of the owner's stand.
  static func isFullAccess(_ text: String) -> Bool {
    let settings = text.split(separator: "\n").map(String.init).filter(isSetting)
    // Of an edit of a file, or a text that does not begin with its setting, nobody knows what else it holds.
    guard let first = settings.first, text.hasPrefix(first) else { return false }
    let isPure = settings.allSatisfy {
      $0.wholeMatch(of: /thing_setting (?:(?:[\w\-]+\.)?full_access|send\.[a-z_]+): .*/) != nil
    }
    return isPure
      && settings.contains {
        $0.wholeMatch(of: /thing_setting (?:[\w\-]+\.)?full_access: .* -> \{.*"choice":"on".*/)
          != nil
      }
  }

  /// Lines that came and went, against sentences.
  static func isDiff(_ text: String) -> Bool {
    text.split(separator: "\n").contains { line in
      ["+", "-", "@@"].contains { line.hasPrefix($0) }
    }
  }

  /// The parts of a setting as it gets signed: `thing_setting send.known: not set -> "send" (loosens)`.
  struct Setting: Equatable {
    let line, kind, key, after: String
    let loosens: Bool

    init?(_ line: String) {
      // A value can hold an arrow of its own, and then nobody can tell where the new one begins.
      guard line.components(separatedBy: " -> ").count == 2,
        let match = line.wholeMatch(of: /([a-z_]+) (\S+): .* -> (.*?)( \(loosens\))?/)
      else { return nil }
      self.line = line
      (kind, key, after) = (String(match.1), String(match.2), String(match.3))
      loosens = match.4 != nil
    }
  }

  /// Each setting in it. None at all when one of them cannot be read, so that nothing is said of only a part.
  static func settings(_ text: String) -> [Setting] {
    let lines = text.split(separator: "\n").map(String.init).filter(isSetting)
    let all = lines.compactMap(Setting.init)
    return all.count == lines.count ? all : []
  }

  /// Words that take the place of others, as people say it: "Was …", "Now …".
  struct Turn: Equatable {
    var was: [String] = []
    var now: [String] = []
  }

  /// Nil for a file with its line numbers, and for a setting, which is read letter by letter.
  static func turns(_ text: String) -> [Turn]? {
    let lines = text.split(whereSeparator: \.isNewline).map(String.init)
    var turns: [Turn] = []
    for line in lines {
      guard let match = line.wholeMatch(of: /([+-])\s*([^+\-\s].*)/),
        line.wholeMatch(of: /[+-] ?[a-z_]+ \S+ = .*/) == nil
      else { return nil }
      let words = String(match.2)
      if match.1 == "-" {
        if turns.last.map({ !$0.now.isEmpty }) ?? true { turns.append(Turn()) }
        turns[turns.count - 1].was.append(words)
      } else {
        if turns.isEmpty { turns.append(Turn()) }
        turns[turns.count - 1].now.append(words)
      }
    }
    return turns.isEmpty ? nil : turns
  }

  /// Such as `thing_setting send.known: not set -> "send" (loosens)`.
  private static func isSetting(_ line: String) -> Bool {
    let kind = line.prefix { $0 != " " }
    return line.contains(" -> ") && kind.allSatisfy { $0 == "_" || ("a"..."z").contains($0) }
  }

  /// A bot may do more with it, as the daemon says at the end of the setting itself. A sentence in which somebody's words
  /// stand does not say so.
  static func loosens(_ text: String) -> Bool {
    text.split(separator: "\n").map(String.init).contains { line in
      (isSetting(line) || line.hasPrefix("No longer \"Never\"")) && line.hasSuffix("(loosens)")
    }
  }

  /// Its own sentences say what it does. A list of lines that came and went does not.
  static func saysItself(_ text: String) -> Bool {
    !isDiff(text) && lines(text).contains { if case .exact = $0 { false } else { true } }
  }

  /// Over the text itself, where something says it in other words above.
  @MainActor static var theSame: some View {
    Text("Technical details: exactly what you sign").font(Letters.small.semibold)
      .foregroundStyle(Tint.ink).accessibilityAddTraits(.isHeader)
  }

  /// A warning without the number under which the project keeps it, which tells the owner nothing.
  static func risk(_ line: String) -> String? {
    guard let match = line.wholeMatch(of: /Accepted risk \d+: (.+)/) else { return nil }
    return match.1.prefix(1).uppercased() + match.1.dropFirst()
  }

  static func lines(_ text: String) -> [Line] {
    text.split(separator: "\n").map(String.init).map {
      if isSetting($0) { return .exact($0) }
      if $0.hasPrefix("• ") { return .point(String($0.dropFirst(2))) }
      return $0.hasSuffix(":") ? .heading($0) : .plain($0)
    }
  }
}

/// What a change does, in the sentences that get signed. The settings letter by letter are not among them.
struct ChangeSentences: View {
  let text: String

  var body: some View {
    let lines = ChangeWords.lines(text).filter { if case .exact = $0 { false } else { true } }
    let firstRisk = lines.firstIndex { line in
      if case .plain(let words) = line { ChangeWords.risk(words) != nil } else { false }
    }
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
        switch line {
        case .heading(let words):
          whole(words).font(Letters.second.semibold).padding(.top, Space.s)
            .accessibilityAddTraits(.isHeader)
        case .point(let words):
          HStack(alignment: .firstTextBaseline, spacing: Space.s) {
            Text(verbatim: "•").accessibilityHidden(true)
            whole(words)
          }
          .font(Letters.second)
        case .plain(let words):
          if index == firstRisk { SheetHeading("What can go wrong") }
          whole(ChangeWords.risk(words) ?? words).font(Letters.second)
        case .exact: EmptyView()
        }
      }
    }
    .foregroundStyle(Tint.ink)
    .accessibilityElement(children: .contain).accessibilityIdentifier("signing.change")
  }

  private func whole(_ words: String) -> some View {
    Text(address: MarkedText.attributed(words)).fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// What was known until now, and what takes its place.
struct WasAndNow: View {
  let turns: [ChangeWords.Turn]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      ForEach(Array(turns.enumerated()), id: \.offset) { _, turn in
        VStack(alignment: .leading, spacing: Space.s) {
          if !turn.was.isEmpty {
            part(turn.now.isEmpty ? "No longer" : "Was", turn.was, Tint.text2)
          }
          if !turn.now.isEmpty { part(turn.was.isEmpty ? nil : "Now", turn.now, Tint.ink) }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func part(_ name: LocalizedStringKey?, _ lines: [String], _ colour: Color) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      if let name { Text(name).font(Letters.small).foregroundStyle(Tint.text2) }
      ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
        Text(address: MarkedText.attributed(line)).font(Letters.message).foregroundStyle(colour)
          .fixedSize(horizontal: false, vertical: true)
      }
    }
    .accessibilityElement(children: .combine)
  }
}

/// The text that gets signed, byte for byte and in its order.
struct ExactText: View {
  let text: String

  /// Joined with line ends they are the text again.
  static func lines(_ text: String) -> [String] {
    text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
  }

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Exactly this is signed:").font(Letters.small.semibold)
      ForEach(Array(Self.lines(text).enumerated()), id: \.offset) { _, line in
        Text(MarkedText.attributed(line.isEmpty ? " " : line)).exactly().font(Letters.codeSmall)
          .fixedSize(horizontal: false, vertical: true)
          .frame(maxWidth: .infinity, alignment: .leading)
      }
    }
    .foregroundStyle(Tint.text2)
    .accessibilityElement(children: .contain).accessibilityIdentifier("signing.text")
  }
}

/// Every line of a change: its sentences and points in their order, and the settings themselves below them. What was added
/// and removed is drawn as such.
struct WholeChange: View {
  let text: String

  var body: some View {
    if let turns = ChangeWords.turns(text) {
      WasAndNow(turns: turns)
    } else if ChangeWords.isDiff(text) {
      DiffView(diff: text)
    } else {
      let settings = ChangeWords.lines(text).compactMap {
        if case .exact(let words) = $0 { words } else { nil }
      }
      VStack(alignment: .leading, spacing: Space.s) {
        ChangeSentences(text: text)
        if !settings.isEmpty {
          ChangeWords.theSame.padding(.top, Space.s)
          ForEach(Array(settings.enumerated()), id: \.offset) { _, words in
            Text(MarkedText.attributed(words)).exactly().font(Letters.codeSmall)
              .foregroundStyle(Tint.text2).fixedSize(horizontal: false, vertical: true)
              .frame(maxWidth: .infinity, alignment: .leading)
          }
        }
      }
    }
  }
}
