import Foundation
import XinuProtocol

/// The Mac reads @name and @[slug] in what was sent (`daemon/src/bots/delegation/mentions.ts`).
/// A tap writes the slug so the words after it cannot become part of a longer name.
enum Mentions {
  static let most = 4
  private static let longest = 40

  enum Help: Equatable {
    case none
    case choices([BotRecord])
    case copied
  }

  static func help(
    for draft: UnsentText, among bots: [BotRecord], besides own: Slug, in space: Slug
  ) -> Help {
    guard draft.text.contains("@") else { return .none }
    // As in ownWords on the Mac, one copied span in the sent text rules out every call.
    // Only an @ the owner wrote needs explaining, even if it came before the paste.
    let copied = draft.ranges.filter { $0.kind == .pasted || $0.kind == .quoted }
    if !copied.isEmpty {
      let (text, sent) = Composition.trimmed(draft.text, copied)
      if !sent.isEmpty {
        for at in text.indices where text[at] == "@" && canBegin(at, in: text) {
          let offset = at.utf16Offset(in: text)
          if !sent.contains(where: { $0.start <= offset && offset < $0.end }) { return .copied }
        }
        return .none
      }
      // Replacing a partial name must not turn a trimmed paste into a span inside the new name.
      if let at = begun(in: draft.text),
        copied.contains(where: { $0.end > at.utf16Offset(in: draft.text) })
      {
        return .none
      }
    }
    let choices = offered(for: draft.text, among: bots, besides: own, in: space)
    return choices.isEmpty ? .none : .choices(choices)
  }

  /// The bots that may be meant by what is being written at the end of the text, by their name.
  static func offered(
    for text: String, among bots: [BotRecord], besides own: Slug, in space: Slug
  ) -> [BotRecord] {
    guard let begun = begun(in: text) else { return [] }
    let here = bots.filter {
      $0.slug != own && $0.state == .active && $0.spaces.contains(space)
    }
    let words = String(text[text.index(after: begun)...])
    // A shared name or the start of a longer name still needs completing.
    if let exact = here.first(where: { $0.name == words || $0.slug == words }),
      unique(words, for: exact, among: bots)
    {
      return []
    }
    let found = here.filter { bot in
      words.isEmpty
        || [bot.name, bot.slug].contains { name in
          name.range(of: words, options: [.anchored, .caseInsensitive, .diacriticInsensitive])
            != nil
        }
    }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    return Array(found.prefix(most))
  }

  /// For a hand-written @name the Mac looks up names and slugs together, longest first.
  private static func unique(
    _ name: String, for bot: BotRecord, among bots: [BotRecord]
  ) -> Bool {
    let key = name.lowercased()
    // A second @ can start another call. The Mac slices by the UTF-16 length of the lowercased key.
    guard !key.isEmpty, !name.hasPrefix("["), !name.contains("@"),
      key.utf16.count == name.utf16.count
    else {
      return false
    }
    let prefix = key + " "
    return !bots.contains { other in
      other.slug != bot.slug
        && [other.name, other.slug].contains {
          let candidate = $0.lowercased()
          return candidate == key || candidate.utf16.starts(with: prefix.utf16)
        }
    }
  }

  static func label(for bot: BotRecord, among bots: [BotRecord]) -> String {
    if bot.name.lowercased() == bot.slug || unique(bot.name, for: bot, among: bots) {
      return bot.name
    }
    return "\(bot.name) @\(bot.slug)"
  }

  /// A choice must still address the same bot if the roster changes while the message waits.
  static func completed(_ text: String, with bot: BotRecord, among bots: [BotRecord]) -> String {
    guard let begun = begun(in: text), bots.contains(bot) else { return text }
    return String(text[...begun]) + "[\(bot.slug)] "
  }

  static func fileQuery(_ draft: UnsentText) -> String? {
    guard let at = begun(in: draft.text), !draft.text[at...].hasPrefix("@["),
      !draft.ranges.contains(where: {
        ($0.kind == .pasted || $0.kind == .quoted) && $0.end > at.utf16Offset(in: draft.text)
      })
    else { return nil }
    return String(draft.text[draft.text.index(after: at)...])
  }

  /// The @ with which a name begins at the end of the text.
  private static func begun(in text: String) -> String.Index? {
    guard let at = text.lastIndex(of: "@"), text.distance(from: at, to: text.endIndex) <= longest,
      !text[at...].contains(where: \.isNewline)
    else { return nil }
    if text[at...].hasPrefix("@["), text[at...].contains("]") { return nil }
    return canBegin(at, in: text) ? at : nil
  }

  private static func canBegin(_ at: String.Index, in text: String) -> Bool {
    guard at > text.startIndex else { return true }
    let before = text[text.index(before: at)]
    return !before.isLetter && !before.isNumber && !"_.%+-/@=&#".contains(before)
  }
}
