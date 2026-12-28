import Foundation

/// The system takes the voice of the bot out of what the microphone hears. This is the net under it: words that are those
/// being spoken at this moment are the bot's own, and nobody has said them.
enum OwnVoice {
  /// One word in so many may be heard wrongly.
  private static let slips = 5

  static func isOwn(_ heard: String, of spoken: [String]) -> Bool {
    let heard = words(heard)
    let spoken = spoken.flatMap(words)
    guard let last = heard.last, heard.count <= spoken.count else { return false }
    return (0...(spoken.count - heard.count)).contains { start in
      let part = spoken[start..<(start + heard.count)]
      let others = zip(part, heard).dropLast().count { $0 != $1 }
      // The last one may still be half.
      return part.last?.hasPrefix(last) == true && others * slips <= heard.count
    }
  }

  private static func words(_ text: String) -> [String] {
    Said.plain(text).split(separator: " ").map(String.init)
  }
}
