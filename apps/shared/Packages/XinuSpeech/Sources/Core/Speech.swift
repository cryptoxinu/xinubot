import Foundation
import Synchronization

/// Turns speech into text on this device. Sound never leaves it, and a missing model is no reason to send it away.
public protocol SpeechInput: Sendable {
  func availability(for locale: Locale) async -> SpeechAvailability
  /// From 0 to 1. It ends when the model is there.
  func installAssets(for locale: Locale) -> AsyncThrowingStream<Double, any Error>
  /// Opens the microphone only if the owner still wants it by then, and throws if not.
  func start(locale: Locale, for wish: TalkWish) async throws
    -> AsyncThrowingStream<TranscriptUpdate, any Error>
  /// Lets go of the microphone at once and gives the final text. It throws when some of the words never became final.
  func finish() async throws -> String
  /// The last result, including words produced while the updates stream was closing.
  var latest: TranscriptUpdate { get async }
  /// Audio with no result yet. The returned reader uses only this device and never opens the microphone.
  func interruptedSpeech() async -> SpeechRetry?
  /// Lets go of the microphone and forgets what was said.
  func cancel() async
  /// What was said until now becomes certain, and listening goes on.
  func settle() async
  /// Whether somebody speaks at this moment, by the loudness alone, so it is there before the first word. Another stream
  /// for each that asks, and one that never says anything where nobody can tell.
  var voice: AsyncStream<Bool> { get }
}

public typealias SpeechRetry = @Sendable () async -> String?

extension SpeechInput {
  public func interruptedSpeech() async -> SpeechRetry? { nil }
  public func settle() async {}
  public var voice: AsyncStream<Bool> { AsyncStream { _ in } }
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

  /// Time on the recognizer's input, in milliseconds, of the result being revised or made final.
  public let span: Range<Int>?

  public init(stable: String, tentative: String, span: Range<Int>? = nil) {
    (self.stable, self.tentative, self.span) = (stable, tentative, span)
  }

  public static let nothing = TranscriptUpdate(stable: "", tentative: "")
}

/// Speaks with a voice of the system.
public protocol SpeechOutput: Sendable {
  /// Returns when it was said or stopped.
  func speak(_ sentence: SpokenText) async throws
  func stopNow() async
  /// This one comes next, so that it can begin without a gap.
  func prepare(_ sentence: SpokenText) async
  /// The sentence waits where it is, until `goOn` or `stopNow`.
  func hold() async
  func goOn() async
}

extension SpeechOutput {
  public func prepare(_ sentence: SpokenText) async {}
  public func hold() async {}
  public func goOn() async {}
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
  /// The sound of a call that a bot is in: the owner hears it, and `speaks` with whoever is there too.
  func beginCall(speaks: Bool) async throws
  func endCall() async
  /// Where sound comes out now.
  var way: SoundWay { get }
  /// The microphone is on the same thing that plays: a headset, and not the microphone of the room.
  var isMicrophoneWorn: Bool { get }
  /// The device and its socket, by a name that is another one after each change.
  var route: String { get }
  /// The app is locked or behind another one, or the owner's data cannot be read now.
  var isAway: Bool { get }
  /// Nobody can go on with a live talk: like `isAway`, but on a Mac another app may be in front.
  var isShut: Bool { get }
  /// The microphone belongs to a call.
  var isInCall: Bool { get }
  /// Another stream for each that asks.
  var events: AsyncStream<AudioEvent> { get }
}

extension AudioSessionController {
  public func beginCall(speaks: Bool) async throws {}
  public func endCall() async {}
}

extension AudioSessionController {
  public var isShut: Bool { isAway }
  /// Whoever cannot say hears the room.
  public var isMicrophoneWorn: Bool { false }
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
  /// The app went away: a lock, another app in front, sleep. It is quiet at once, and nothing is read later.
  case away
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

/// Why the app is away. Several reasons can hold at once, and each ends by itself.
public final class Away: Sendable {
  public enum Reason: Sendable { case behind, locked, asleep, otherAccount }
  private let reasons = Mutex<Set<Reason>>([])
  private let events: AudioEvents

  public init(_ events: AudioEvents) { self.events = events }

  public var isAway: Bool { reasons.withLock { !$0.isEmpty } }
  /// Another app in front is no reason here.
  public var isShut: Bool { reasons.withLock { !$0.subtracting([.behind]).isEmpty } }

  public func begins(_ reason: Reason) {
    _ = reasons.withLock { $0.insert(reason) }
    events.tell(.away)
  }
  public func ends(_ reason: Reason) { _ = reasons.withLock { $0.remove(reason) } }
  /// The app is in front again, which the system lets nobody be who is locked out or asleep.
  public func returns() { reasons.withLock { $0 = [] } }
}
