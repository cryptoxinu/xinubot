import Foundation
import Synchronization

/// Turns speech into text on this device. Sound never leaves it, and a missing model is no reason to send it away.
public protocol SpeechInput: Sendable {
  func availability(for locale: Locale) async -> SpeechAvailability
  /// From 0 to 1. It ends when the model is there.
  func installAssets(for locale: Locale) -> AsyncThrowingStream<Double, any Error>
  func start(locale: Locale) async throws -> AsyncThrowingStream<TranscriptUpdate, any Error>
  /// Lets go of the microphone at once and gives the final text.
  func finish() async throws -> String
  /// Lets go of the microphone and forgets what was said.
  func cancel() async
}

public enum SpeechAvailability: Sendable, Equatable {
  case ready
  case needsDownload(bytes: Int64?)
  case downloading
  case unsupportedLocale
  case unsupportedDevice
  case microphoneDenied
}

/// All that was heard in this turn. The tentative words may still change.
public struct TranscriptUpdate: Sendable, Equatable {
  public let stable: String
  public let tentative: String

  public init(stable: String, tentative: String) {
    (self.stable, self.tentative) = (stable, tentative)
  }

  public static let nothing = TranscriptUpdate(stable: "", tentative: "")
}

/// Speaks with a voice of the system.
public protocol SpeechOutput: Sendable {
  /// Returns when it was said or stopped.
  func speak(_ sentence: SpokenText) async throws
  func stopNow() async
}

public struct SpokenText: Sendable, Equatable {
  public let text: String
  public let locale: Locale
  public let messageId: String
  /// The system's name of the voice. Without one the system takes its own for the language.
  public let voice: String?
  /// 1 is as fast as people speak.
  public let rate: Double

  public init(
    text: String, locale: Locale, messageId: String, voice: String? = nil, rate: Double = 1
  ) {
    self.text = text
    self.locale = locale
    self.messageId = messageId
    self.voice = voice
    self.rate = rate
  }
}

public enum SpeechOutputError: Error, Equatable { case noVoice }

public enum MicrophonePermission: Sendable { case notAsked, granted, denied }

/// The system's own question about the microphone.
public protocol Microphone: Sendable {
  var permission: MicrophonePermission { get }
  func ask() async -> Bool
}

/// What differs between the phone and the Mac: the audio session there, the input and output devices here.
public protocol AudioSessionController: Sendable {
  func beginListening() async throws
  func endListening() async
  /// Other sound becomes quieter for as long as a reply is read.
  func beginSpeaking() async
  func endSpeaking() async
  /// Where sound comes out now.
  var way: SoundWay { get }
  /// The microphone belongs to a call.
  var isInCall: Bool { get }
  /// Another stream for each that asks.
  var events: AsyncStream<AudioEvent> { get }
}

/// Where sound comes out, as far as the system can say.
public enum SoundWay: Sendable, Equatable {
  /// Only the owner hears it.
  case headphones
  /// The system says the same of headphones and of a loudspeaker of this kind. Whether it is worn only the owner knows.
  case unsure(SoundDevice)
  /// Others may hear it. So it is also whenever nothing is known.
  case open
}

public struct SoundDevice: Sendable, Equatable {
  /// The same each time it connects.
  public let id: String
  /// As the owner knows it. It is shown and written down nowhere.
  public let name: String

  public init(id: String, name: String) { (self.id, self.name) = (id, name) }
}

public enum AudioEvent: Sendable, Equatable {
  /// A call, an alarm or another app took the sound.
  case interrupted
  /// Another app is in front. Nobody listens on, and a reply is read to its end.
  case leftFront
  /// It comes out somewhere else now.
  case routeChanged
  /// Another microphone, and it may go on.
  case inputChanged
  case inputLost
  /// A call began or ended.
  case callChanged
}

/// Tells everybody who listens the same.
public final class AudioEvents: Sendable {
  private let listeners = Mutex<[UUID: AsyncStream<AudioEvent>.Continuation]>([:])

  public init() {}

  public func tell(_ event: AudioEvent) {
    for listener in listeners.withLock({ Array($0.values) }) { listener.yield(event) }
  }

  public var hasListener: Bool { listeners.withLock { !$0.isEmpty } }

  public func stream() -> AsyncStream<AudioEvent> {
    let (stream, listener) = AsyncStream<AudioEvent>.makeStream()
    let id = UUID()
    listeners.withLock { $0[id] = listener }
    listener.onTermination = { [weak self] _ in
      _ = self?.listeners.withLock { $0.removeValue(forKey: id) }
    }
    return stream
  }
}
