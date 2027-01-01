import Foundation

/// The name of a bot that the owner calls, and whose it is.
public struct WakeName: Sendable, Hashable {
  public let bot: String
  public let name: String

  public init(bot: String, name: String) { (self.bot, self.name) = (bot, name) }
}

/// A name at the beginning of what was said, and the words after it.
public struct WakeCall: Sendable, Equatable {
  public let bot: String
  public let words: String
  /// The words ask the bot for something. Else somebody may only have spoken about it, and they wait in the field.
  public let asks: Bool

  public init(bot: String, words: String = "", asks: Bool = true) {
    (self.bot, self.words, self.asks) = (bot, words, asks)
  }
}

/// Reads on this Mac whether words after a name were meant for that bot. A name is said in many a talk about it.
public protocol CallReader: Sendable {
  /// Nil: nobody here can say.
  func asks(_ words: String, of name: String) async -> Bool?
}

extension WakeCall {
  /// Before the name one word may stand, such as "hey". Whoever only speaks about a bot names it later in the sentence.
  private static let before = 1

  public static func find(_ names: [WakeName], in text: String) -> WakeCall? {
    let words = text.split(whereSeparator: \.isWhitespace)
    // Of "Nova" and "Nova Kim" the longer one is meant when both fit.
    let sounds = names.map { ($0, NameSound($0.name)) }.sorted { $0.1.count > $1.1.count }
    var isStart = true
    var place = 0
    for (index, word) in words.enumerated() {
      if isStart { place = 0 }
      if place <= before {
        for (name, sound) in sounds {
          guard let count = sound.fits(words[index...]) else { continue }
          let end = words[index + count - 1].endIndex
          let rest = text[end...].drop { $0.isWhitespace || $0.isPunctuation }
          return WakeCall(bot: name.bot, words: String(rest))
        }
      }
      place += 1
      isStart = word.last.map { ".!?".contains($0) } ?? false
    }
    return nil
  }
}

/// How a name sounds, roughly. The analyser writes a name that it does not know as words that sound the same: "Xinu"
/// becomes "Zeenu" or "see new".
struct NameSound: Sendable {
  private let plain: String
  private let sound: [Character]
  /// So many words the name has.
  let count: Int

  /// So long a sound may differ by one. A shorter one would be too many other words.
  private static let long = 6
  /// A name that sounds as short as "Al" is taken only as it is written.
  private static let short = 3

  init(_ name: String) {
    plain = Self.letters(name[...])
    sound = Self.sound(of: plain)
    count = name.split(whereSeparator: \.isWhitespace).count
  }

  /// How many of the first words are this name. Nil: none.
  func fits(_ words: ArraySlice<Substring>) -> Int? {
    guard !plain.isEmpty else { return nil }
    var said = ""
    for (index, word) in words.prefix(count + 1).enumerated() {
      said += Self.letters(word)
      if said == plain { return index + 1 }
      guard sound.count >= Self.short else { continue }
      let other = Self.sound(of: said)
      if other == sound { return index + 1 }
      if sound.count >= Self.long, other.first == sound.first,
        Self.isOneOff(other, sound)
      {
        return index + 1
      }
    }
    return nil
  }

  private static func letters(_ word: Substring) -> String {
    word.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
      .filter { $0.isLetter || $0.isNumber }.lowercased()
  }

  /// Vowels that follow each other become one of three, and consonants that sound the same become one.
  private static func sound(of word: String) -> [Character] {
    var letters = word
    for (from, to) in [("ph", "f"), ("ck", "k"), ("sh", "s"), ("wh", "w"), ("gh", "")] {
      letters = letters.replacingOccurrences(of: from, with: to)
    }
    if letters.hasPrefix("kn") { letters.removeFirst() }
    let all = Array(letters)
    var made: [Character] = []
    var index = 0
    while index < all.count {
      if isVowel(all[index]) {
        let run = all[index...].prefix(while: isVowel)
        index += run.count
        // Nobody says the e at the end of "house".
        if index == all.count, run.elementsEqual("e"), made.count > 1 { break }
        made.append(vowel(run))
        continue
      }
      let next = index + 1 < all.count ? all[index + 1] : " "
      for one in consonant(all[index], before: next, isFirst: index == 0) where made.last != one {
        made.append(one)
      }
      index += 1
    }
    return made
  }

  private static func isVowel(_ letter: Character) -> Bool { "aeiouyw".contains(letter) }

  private static func vowel(_ run: ArraySlice<Character>) -> Character {
    if run.contains(where: { "ouw".contains($0) }) { return "u" }
    return run.first == "a" ? "a" : "i"
  }

  private static func consonant(
    _ letter: Character, before next: Character, isFirst: Bool
  ) -> [Character] {
    switch letter {
    case "x": isFirst ? ["s"] : ["k", "s"]
    case "z": ["s"]
    case "c": "eiy".contains(next) ? ["s"] : ["k"]
    case "q": ["k"]
    case "h": isFirst ? ["h"] : []
    default: [letter]
    }
  }

  /// One sound more, less or another.
  private static func isOneOff(_ a: [Character], _ b: [Character]) -> Bool {
    guard abs(a.count - b.count) <= 1 else { return false }
    let start = zip(a, b).prefix { $0 == $1 }.count
    let (restA, restB) = (a.dropFirst(start), b.dropFirst(start))
    return restA.dropFirst() == restB.dropFirst() || restA.dropFirst() == restB
      || restA == restB.dropFirst()
  }
}
