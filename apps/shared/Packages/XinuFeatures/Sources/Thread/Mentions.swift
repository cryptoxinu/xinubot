import Foundation
import XinuProtocol

/// Another bot is called into a talk with @ and its name. The Mac finds the name in what was sent
/// (`daemon/src/bots/delegation/mentions.ts`); this only helps to write one.
enum Mentions {
  static let most = 4
  private static let longest = 40

  /// The bots that may be meant by what is being written at the end of the text, by their name.
  static func offered(
    for text: String, among bots: [BotRecord], besides own: Slug, in space: Slug
  ) -> [BotRecord] {
    guard let begun = begun(in: text) else { return [] }
    let here = bots.filter {
      $0.slug != own && $0.state == .active && $0.spaces.contains(space)
    }
    let words = String(text[text.index(after: begun)...])
    let found = here.filter { bot in
      [bot.name, bot.slug].contains { name in
        name.range(of: words, options: [.anchored, .caseInsensitive, .diacriticInsensitive]) != nil
          || words.isEmpty
      }
    }
    // It is written already.
    guard !here.contains(where: { $0.name == words || $0.slug == words }) else { return [] }
    return Array(
      found.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.prefix(most))
  }

  /// The text with the whole name. Two may have the same one, and then the short name says who is meant.
  static func completed(_ text: String, with bot: BotRecord, among bots: [BotRecord]) -> String {
    guard let begun = begun(in: text) else { return text }
    let isAlone = !bots.contains {
      $0.slug != bot.slug && $0.name.caseInsensitiveCompare(bot.name) == .orderedSame
    }
    return String(text[...begun]) + (isAlone ? bot.name : bot.slug) + " "
  }

  /// The @ with which a name begins at the end of the text.
  private static func begun(in text: String) -> String.Index? {
    guard let at = text.lastIndex(of: "@"), text.distance(from: at, to: text.endIndex) <= longest,
      !text[at...].contains(where: \.isNewline)
    else { return nil }
    guard at > text.startIndex else { return at }
    let before = text[text.index(before: at)]
    let isInside = before.isLetter || before.isNumber || "_.%+-/@=&#".contains(before)
    return isInside ? nil : at
  }
}
