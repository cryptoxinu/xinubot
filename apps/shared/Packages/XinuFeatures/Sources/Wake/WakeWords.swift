import Foundation

enum WakeWords {
  static func does(_ isOn: Bool) -> String { isOn ? "a live talk begins" : "nothing happens" }

  /// Why nobody listens although it is switched on. Nil: somebody does, or it needs no word.
  static func line(_ state: WakeDesk.State) -> String? {
    switch state {
    case .off, .listening, .called, .waiting(.busy), .waiting(.away): nil
    case .waiting(.noNames): "It begins once you have opened the app."
    case .waiting(.loading): "One moment, this Mac gets ready to listen."
    case .waiting(.asking): "macOS asks whether Xinu Bot may listen. Choose Allow."
    case .stuck(.refused):
      "Xinu Bot may not use the microphone. Allow it in System Settings, Privacy & Security, Microphone."
    case .stuck(.unsupported): "This Mac cannot write down what is said in your language."
    case .stuck(.failed): "The microphone does not work now. I try again."
    }
  }

  static func lost(_ words: String) -> String {
    "I heard you, but could not open the talk. You said: “\(words)”"
  }

  static let about =
    "Say the name first and then what you want, in one breath. Only this Mac listens for it. Until it hears a name nothing is kept and nothing leaves the Mac, and macOS shows its orange dot for as long as it listens."

  static let onPhone =
    "An iPhone lets only Siri listen for a name. Say “Hey Siri, talk live in Xinu Bot”, or give Talk Live to the action button: Settings, Action Button, Shortcut."
}
