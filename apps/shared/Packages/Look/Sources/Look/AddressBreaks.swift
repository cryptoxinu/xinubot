import SwiftUI

/// Where a mail address may go on in the next line: after "@" and before a dot. Without these places the system breaks it
/// at any letter, and half a word reads as another address.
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
    guard words.contains("@") else { return [] }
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
    word.firstIndex(of: "@").map { $0 != word.startIndex } == true
  }

  private static func parts(of word: [Character]) -> [Int] {
    word.indices.dropLast().compactMap { index -> Int? in
      guard word[index + 1].isLetter || word[index + 1].isNumber else { return nil }
      return switch word[index] {
      case "@": index + 1
      case "." where index > 0: index
      default: nil
      }
    }
  }
}

extension Text {
  /// `exactly()` these words, in which a mail address may stand. What VoiceOver reads holds none of the marks.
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
