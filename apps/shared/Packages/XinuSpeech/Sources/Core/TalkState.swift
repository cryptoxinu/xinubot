import Foundation

public enum TalkState: Sendable, Equatable {
  case idle
  case preparing
  case listening
  case finishing
  case review(String)
  case speaking(messageId: String)
  case failed(TalkFailure)

  /// The microphone may be on.
  public var isHearing: Bool { self == .preparing || self == .listening || self == .finishing }
  public var isSpeaking: Bool { if case .speaking = self { true } else { false } }
}

public enum TalkFailure: String, Sendable, CaseIterable {
  case microphoneDenied, modelMissing, languageUnsupported, interrupted, noSpeech, tooLong
  case audioUnavailable
}

/// What has to be settled before anybody can listen.
public enum TalkQuestion: Sendable, Equatable {
  /// One sentence says why, and then the system asks.
  case microphone
  case download(bytes: Int64?)
  /// From 0 to 1. Nil while the system does it by itself.
  case downloading(Double?)
}

/// One line about something that is no failure of the turn.
public enum TalkNote: Sendable, Equatable {
  /// Nobody spoke for a minute.
  case fellSilent
  case notStopped
  case downloaded
  case downloadFailed
  case noVoice
}

/// What a stop word would stop.
public enum TurnWork: Sendable { case nothing, atWork, asking }

/// Where the words of a turn go: the field of one talk, by the same way as typed ones.
@MainActor
public protocol TurnSink: AnyObject {
  /// Nothing was in the field when the turn began.
  var wasEmpty: Bool { get }
  var work: TurnWork { get }
  /// A turn begins. What is in the field now stays in front of its words.
  func begin()
  /// The words that are certain so far.
  func hold(_ words: String)
  /// Takes the words of this turn out again.
  func drop()
  /// The turn is over. The words stay for the owner to look at.
  func review(_ words: String)
  func submit() async
  /// Sends the word at once. It throws when there is no live link, and nothing waits.
  func stop(_ word: String) async throws
  /// The owner said how this device should listen or speak. Returns whether that was all he said.
  func took(setting words: String) -> Bool
}

@MainActor
public protocol TalkSession: AnyObject {
  var state: TalkState { get }
  func press()
  func release()
  func cancel()
}
