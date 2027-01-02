import Foundation
import Look
import SwiftUI
import XinuSpeech

/// Says a value of the vault with a voice of this device (R-728). No model has a part in it, and nothing is sent.
enum ReadAloud {
  /// On since 2027-01-01 by the owner's decision. Still owed: a made-up door code was read aloud on a real iPhone and a real
  /// Mac with their network off, and the sound ended with the sheet, with "Hide" and with the lock of the device.
  static let isOn = true

  /// Longer ones are sentences, and are read as such.
  private static let long = 60
  private static let names: [Character: String] = [
    " ": "space", ".": "dot", ",": "comma", ":": "colon", ";": "semicolon", "-": "dash",
    "_": "underscore", "/": "slash", "\\": "backslash", "|": "bar", "@": "at", "#": "hash",
    "$": "dollar", "%": "percent", "&": "and sign", "*": "star", "+": "plus", "=": "equals",
    "!": "exclamation mark", "?": "question mark", "(": "open bracket", ")": "close bracket",
    "[": "open square bracket", "]": "close square bracket", "{": "open brace", "}": "close brace",
    "<": "less than", ">": "greater than", "~": "tilde", "^": "caret", "`": "backtick",
    "'": "apostrophe", "\"": "quotation mark", "’": "apostrophe",
  ]

  /// A password letter by letter, with what the ear cannot tell; a note or an address as it stands.
  static func words(_ field: String, _ text: String) -> String {
    guard !["text", "codes"].contains(field), text.count <= long else { return text }
    return text.map { letter in
      if let name = names[letter] { return name }
      return letter.isUppercase ? "capital \(letter)" : String(letter)
    }.joined(separator: ", ")
  }
}

/// Begins and ends the reading of one value. It ends with the value: whoever hides it hears no more of it.
struct ReadAloudButton: View {
  let field: String
  let text: String
  let output: any SpeechOutput
  @State private var reading: Task<Void, Never>?
  @State private var hasNoVoice = false

  var body: some View {
    VStack(spacing: Space.xs) {
      WordButton(reading == nil ? "Read aloud" : "Stop reading", id: "show.read.\(field)") {
        reading == nil ? begin() : end()
      }
      if hasNoVoice {
        Text("This device has no voice for it.").font(Letters.small).foregroundStyle(Tint.text2)
      }
    }
    .onDisappear(perform: end)
  }

  private func begin() {
    hasNoVoice = false
    let said = SpokenText(
      text: ReadAloud.words(field, text), locale: .current, messageId: "vault", rate: 0.8)
    reading = Task {
      do { try await output.speak(said) } catch { hasNoVoice = true }
      if !Task.isCancelled { reading = nil }
    }
  }

  private func end() {
    guard let reading else { return }
    reading.cancel()
    self.reading = nil
    Task { await output.stopNow() }
  }
}
