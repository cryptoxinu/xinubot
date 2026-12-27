import Foundation
import XinuProtocol

/// Another bot is called into a talk with @ and its name. The Mac finds the name in what was sent
/// (`daemon/src/bots/delegation/mentions.ts`); this only helps to write one.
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
    return Array(found.lazy.filter { address(for: $0, among: bots) != nil }.prefix(most))
  }

  /// The Mac looks up names and slugs together, including those of the bot already in the talk.
  private static func unique(
    _ name: String, punctuation: String = "", for bot: BotRecord, among bots: [BotRecord]
  ) -> Bool {
    let key = name.lowercased()
    // A second @ can start another call. The Mac slices by the UTF-16 length of the lowercased key.
    guard !key.isEmpty, !name.contains("@"), key.utf16.count == name.utf16.count else {
      return false
    }
    // The longest match wins. Neither the punctuation nor the words after the space
    // may turn this address into another bot's name.
    let end = key + punctuation
    let prefix = end + " "
    return !bots.contains { other in
      other.slug != bot.slug
        && [other.name, other.slug].contains {
          let candidate = $0.lowercased()
          return candidate == key || candidate == end || candidate.utf16.starts(with: prefix.utf16)
        }
    }
  }

  private static func address(
    for bot: BotRecord, among bots: [BotRecord]
  ) -> (name: String, punctuation: String)? {
    for punctuation in ["", ","] {
      for name in [bot.name, bot.slug]
      where unique(name, punctuation: punctuation, for: bot, among: bots) {
        return (name, punctuation)
      }
    }
    return nil
  }

  static func label(for bot: BotRecord, among bots: [BotRecord]) -> String {
    address(for: bot, among: bots)?.name == bot.name ? bot.name : "\(bot.name) @\(bot.slug)"
  }

  static func completed(_ text: String, with bot: BotRecord, among bots: [BotRecord]) -> String {
    guard let begun = begun(in: text), let address = address(for: bot, among: bots) else {
      return text
    }
    return String(text[...begun]) + address.name + address.punctuation + " "
  }

  /// The @ with which a name begins at the end of the text.
  private static func begun(in text: String) -> String.Index? {
    guard let at = text.lastIndex(of: "@"), text.distance(from: at, to: text.endIndex) <= longest,
      !text[at...].contains(where: \.isNewline)
    else { return nil }
    return canBegin(at, in: text) ? at : nil
  }

  private static func canBegin(_ at: String.Index, in text: String) -> Bool {
    guard at > text.startIndex else { return true }
    let before = text[text.index(before: at)]
    return !before.isLetter && !before.isNumber && !"_.%+-/@=&#".contains(before)
  }
}
