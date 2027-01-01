import XinuProtocol

/// The notes of a meeting on this device (W8), for what a bot or another device of the owner's asks of it.
public protocol OwnerMeetings: Sendable {
  /// Always says something, also why it cannot: whoever asks waits for it.
  func answer(_ asked: MeetingAsked) async -> MeetingSaid
  /// The owner has deleted these for good, so nothing of them stays here either.
  func forget(_ meetings: [MeetingId]) async
}
