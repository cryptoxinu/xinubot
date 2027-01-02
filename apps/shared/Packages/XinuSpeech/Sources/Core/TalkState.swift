import Foundation
import Synchronization
import XinuProtocol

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
  /// The last words never became certain. What is certain waits for the owner, and nothing else comes of it.
  case unfinished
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
  /// The microphone was allowed while the app was not in front, so nobody listens yet.
  case allowed
}

/// What a stop word would stop.
public enum TurnWork: Sendable { case nothing, atWork, asking }

/// Where the words of a turn go. Until the turn is over they have a place of their own on this device, and not the field,
/// which the owner's other devices see too.
@MainActor
public protocol TurnSink: AnyObject {
  var work: TurnWork { get }
  var workId: String? { get }
  /// The field was empty when the turn began, and nobody has written or put anything into it since.
  var isUntouched: Bool { get }
  func begin()
  /// The words that are certain so far, so that a lock or a crash takes no more than the last ones.
  func keep(_ words: String)
  /// Nothing comes of the words of this turn.
  func drop()
  /// Puts the words behind what is in the field now. The owner sends them.
  func write(_ words: String)
  /// Sends these words and nothing else, with how they were heard. Returns whether they are kept to be sent.
  func send(_ words: String, heard: TextBlock.Heard) async -> Bool
  /// Sends the word at once. It throws when there is no live link, and nothing waits.
  func stop(_ word: String, heard: TextBlock.Heard) async throws
  /// The owner said how this device should listen or speak. Returns whether that was all he said.
  func took(setting words: String) -> Bool
}

/// One press of the button. Taking the microphone has several waits in it, and after each of them this says whether the
/// owner still wants it.
public final class TalkWish: Sendable {
  private let isOver = Mutex(false)

  public init() {}

  public var isWanted: Bool { !isOver.withLock { $0 } }
  func end() { isOver.withLock { $0 = true } }
}

@MainActor
public protocol TalkSession: AnyObject {
  var state: TalkState { get }
  func press()
  func release()
  func cancel()
}
