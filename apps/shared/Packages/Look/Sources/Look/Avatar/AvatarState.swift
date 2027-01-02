/// What a bot does right now. Its avatar shows it, and a word beside it says it.
public enum AvatarState: String, CaseIterable, Codable, Sendable {
  case idle, heard, working, waiting, needs, done, asleep

  /// For VoiceOver. Nothing happens in `idle`, so nothing is said.
  public var word: String? {
    switch self {
    case .idle: nil
    case .heard: "read your message"
    case .working: "working"
    case .waiting: "waiting"
    case .needs: "needs you"
    case .done: "done"
    case .asleep: "asleep"
    }
  }

  /// In a list only these move. Many bots that breathe at once would never let the eye rest.
  var movesEverywhere: Bool {
    switch self {
    case .heard, .working, .needs, .done: true
    case .idle, .waiting, .asleep: false
    }
  }
}
