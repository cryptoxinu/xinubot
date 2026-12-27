import XinuProtocol

/// Apple's Notes on this device, for one question at a time. It only reads (R-640).
public protocol OwnerNotes: Sendable {
  /// Always says something, also why it cannot: whoever asks waits for it.
  func answer(_ asked: NotesAsked) async -> NotesAnswer
}
