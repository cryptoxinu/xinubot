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

  /// Over one list of both, as an older daemon writes it. A newer one has a list for what asks, and one for what is off.
  static let offOrAsks = "What stays off, or still asks:"
  static let off = "What stays off:"

  static func lines(_ text: String) -> [Line] {
    text.split(separator: "\n").map(String.init).map {
      if isSetting($0) { return .exact($0) }
      if $0.hasPrefix("• ") { return .point(String($0.dropFirst(2))) }
      return $0.hasSuffix(":") ? .heading($0) : .plain($0)
    }
  }
}

/// Every line of a change: sentences and points in their order, and the settings themselves below them. What was added and
/// removed is drawn as such.
struct WholeChange: View {
  let text: String
  var fullAccess = false

  var body: some View {
    if ChangeWords.isDiff(text) {
      DiffView(diff: text)
    } else {
      let lines = ChangeWords.lines(text)
      let settings = lines.compactMap { if case .exact(let words) = $0 { words } else { nil } }
      let firstRisk = lines.firstIndex { line in
        guard case .plain(let words) = line else { return false }
        return words.hasPrefix("Accepted risk ")
      }
      VStack(alignment: .leading, spacing: Space.s) {
        ForEach(Array(lines.enumerated()), id: \.offset) { index, line in
          switch line {
          case .heading(let words):
            if fullAccess, words == ChangeWords.offOrAsks { limits }
            whole(words).font(Letters.second.semibold).padding(.top, Space.s)
              .accessibilityAddTraits(.isHeader)
            if fullAccess, words == ChangeWords.off { blocked }
          case .point(let words):
            HStack(alignment: .firstTextBaseline, spacing: Space.s) {
              Text(verbatim: "•").accessibilityHidden(true)
              whole(words)
            }
            .font(Letters.second)
          case .plain(let words):
            if fullAccess, index == firstRisk {
              SheetHeading("You accept these risks only if you sign")
            }
            whole(words).font(Letters.second)
          case .exact: EmptyView()
          }
        }
        if !settings.isEmpty {
          ChangeWords.theSame.padding(.top, Space.s)
          ForEach(Array(settings.enumerated()), id: \.offset) { _, words in
            whole(words).font(Letters.codeSmall).foregroundStyle(Tint.text2)
          }
          if settings.contains(where: { $0.contains(#""manifest":""#) }) {
            Text(
              "The long number stands for exactly the list above, so nothing can be added to it later."
            )
            .font(Letters.small).foregroundStyle(Tint.text2)
          }
        }
      }
      .foregroundStyle(Tint.ink)
      .accessibilityElement(children: .contain).accessibilityIdentifier("signing.change")
    }
  }

  /// What the owner's own choices keep off, beside the list of what is off for everybody.
  private var blocked: some View {
    Text("Anything set to “Never” stays blocked. Permissions you turned off on your Mac stay off.")
      .font(Letters.second).fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private var limits: some View {
    SheetHeading("Still needs your approval")
    Text(
      "Bots must ask before deleting files for good or getting more permissions. “Ask me” and “Always ask” still apply."
    )
    .font(Letters.second).fixedSize(horizontal: false, vertical: true)
    SheetHeading("Stays off")
    Text("Bots can’t spend real money.")
      .font(Letters.second).fixedSize(horizontal: false, vertical: true)
    blocked
  }

  private func whole(_ words: String) -> some View {
    Text(MarkedText.attributed(words)).exactly().fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
  }
}
