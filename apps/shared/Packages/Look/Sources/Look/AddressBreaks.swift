import SwiftUI

/// Where the address of a person or a site may go on in the next line: before a dot, and after "@", a slash or a
/// hyphen. Without these places the system breaks it at any letter, and half a word reads as another address.
enum AddressBreaks {
  /// It has no width, and allows a new line where it stands.
  static let mark: Character = "\u{200B}"

  /// Every word that holds no address stays as it is.
  static func marked(_ words: AttributedString) -> AttributedString {
    var marked = words
    // From the end, so that the places before stay where they are.
    for place in places(in: String(words.characters)).reversed() {
      let index = marked.index(marked.startIndex, offsetByCharacters: place)
      marked.characters.insert(mark, at: index)
    }
    return marked
  }

  /// Before which of its letters a new line may begin.
  static func places(in words: String) -> [Int] {
    guard words.contains(where: { $0 == "@" || $0 == "." }) else { return [] }
    var places: [Int] = []
    var (rest, start) = (words[...], 0)
    while let first = rest.first {
      let word = rest.prefix { $0.isWhitespace == first.isWhitespace }
      if isAddress(word) { places += parts(of: Array(word)).map { start + $0 } }
      start += word.count
      rest = rest[word.endIndex...]
    }
    return places
  }

  private static func isAddress(_ word: Substring) -> Bool {
    word.firstIndex(of: "@").map { $0 != word.startIndex } ?? isSite(word)
  }

  /// "timetable.example", also with "https://" before it and a path behind it. The end of the name begins with a letter
  /// and has more of them, which "3.5" and "e.g." have not. A name of a file looks the same and may break the same way.
  private static func isSite(_ word: Substring) -> Bool {
    let bare = word.trimmingPrefix { !isPart($0) }
    let start = bare.firstRange(of: "://")?.upperBound ?? bare.startIndex
    var name = bare[start...].prefix { isPart($0) || $0 == "." || $0 == "-" }
    while name.last == "." || name.last == "-" { name.removeLast() }
    let parts = name.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count > 1, parts.allSatisfy({ !$0.isEmpty }), let end = parts.last else {
      return false
    }
    return end.count > 1 && end.first?.isLetter == true
  }

  private static func isPart(_ letter: Character) -> Bool { letter.isLetter || letter.isNumber }

  private static func parts(of word: [Character]) -> [Int] {
    word.indices.dropLast().compactMap { index -> Int? in
      guard isPart(word[index + 1]) else { return nil }
      return switch word[index] {
      case "@", "/", "-": index + 1
      case "." where index > 0: index
      default: nil
      }
    }
  }
}

extension Text {
  /// `exactly()` these words, in which the address of a person or a site may stand. What VoiceOver reads holds none of
  /// the marks.
  public init(address words: String) { self.init(address: AttributedString(words)) }

  /// The same for words of which some have a look of their own.
  public init(address words: AttributedString) {
    let marked = AddressBreaks.marked(words)
    let text = Text(marked).exactly()
    self =
      marked == words
      ? text : text.accessibilityLabel(Text(verbatim: String(words.characters)))
  }
}
