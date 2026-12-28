import XinuProtocol

/// Where the words of a turn by voice wait, sealed like any other unsent text, until the turn is over and they are sent
/// or stand in the field. No other device sees them there, and a lock or a crash does not take them.
public enum Dictated {
  private static let prefix = "dictated:"

  public static func place(for thread: ThreadId) -> ThreadId { prefix + thread }
  public static func isPlace(_ thread: ThreadId) -> Bool { thread.hasPrefix(prefix) }
}
