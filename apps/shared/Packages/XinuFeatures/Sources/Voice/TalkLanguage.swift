import Foundation
import NaturalLanguage
import XinuProtocol

/// In which language the owner writes, as far as this device can tell. Nothing of it is sent or kept.
enum TalkLanguage {
  private static let needed = 3
  /// Two words can be of any language.
  private static let leastLetters = 12

  /// The language of the last typed messages, when it is the same in all of them and not that of `locale`.
  static func other(than locale: Locale, in messages: [MessageRecord]) -> String? {
    let typed = messages.reversed().lazy.compactMap(typedText).prefix(needed)
    let found = typed.map(language)
    guard found.count == needed, let first = found.first ?? nil, found.allSatisfy({ $0 == first }),
      first != locale.language.languageCode?.identifier
    else { return nil }
    return first
  }

  private static func typedText(_ message: MessageRecord) -> String? {
    guard message.role == .owner else { return nil }
    let texts = message.blocks.compactMap { block -> String? in
      // What was pasted or quoted says nothing about the owner.
      guard case .text(let text) = block, text.inputKind == .typed, text.ranges?.isEmpty != false
      else { return nil }
      return text.text
    }
    return texts.isEmpty ? nil : texts.joined(separator: " ")
  }

  private static func language(of text: String) -> String? {
    guard text.count(where: \.isLetter) >= leastLetters else { return nil }
    let recognizer = NLLanguageRecognizer()
    recognizer.processString(text)
    return recognizer.dominantLanguage.flatMap {
      Locale(identifier: $0.rawValue).language.languageCode?.identifier
    }
  }
}
