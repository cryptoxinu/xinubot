import SwiftUI

/// Where a mail address may go on in the next line: after "@" and before a dot. Without these places the system breaks it
/// at any letter, and half a word reads as another address.
enum AddressBreaks {
  /// It has no width, and allows a new line where it stands.
  static let mark: Character = "\u{200B}"

  /// Every word that holds no address stays as it is.
  static func marked(_ words: String) -> String {
    guard words.contains("@") else { return words }
    var marked = ""
    var rest = words[...]
    while let first = rest.first {
      let word = rest.prefix { $0.isWhitespace == first.isWhitespace }
      marked += isAddress(word) ? parts(of: word) : String(word)
      rest = rest[word.endIndex...]
    }
    return marked
  }

  private static func isAddress(_ word: Substring) -> Bool {
    word.firstIndex(of: "@").map { $0 != word.startIndex } == true
  }

  private static func parts(of word: Substring) -> String {
    var marked = ""
    for index in word.indices {
      let next = word[word.index(after: index)...].first
      let goesOn = next.map { $0.isLetter || $0.isNumber } == true
      if word[index] == ".", goesOn, index != word.startIndex { marked.append(mark) }
      marked.append(word[index])
      if word[index] == "@", goesOn { marked.append(mark) }
    }
    return marked
  }
}

extension Text {
  /// `exactly()` these words, in which a mail address may stand. What VoiceOver reads holds none of the marks.
  public init(address words: String) {
    let marked = AddressBreaks.marked(words)
    let text = Text(verbatim: marked).exactly()
    self = marked == words ? text : text.accessibilityLabel(Text(verbatim: words))
  }
}
