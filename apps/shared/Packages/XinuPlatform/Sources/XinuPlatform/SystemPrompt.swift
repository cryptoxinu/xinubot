/// The line in the window in which the system asks for a face or a finger.
public enum SystemPrompt {
  /// A Mac puts it into a sentence of its own, "“Xinu Bot” is trying to …", so it goes on in small letters.
  public static func afterName(_ words: String) -> String {
    words.prefix(1).lowercased() + words.dropFirst()
  }
}
