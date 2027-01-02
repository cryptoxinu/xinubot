import AVFAudio
import Foundation
import Synchronization
import XinuSpeech

/// The voices of the system, which speak on the device.
@MainActor
public final class SystemSpeechOutput: SpeechOutput {
  private let synthesizer = AVSpeechSynthesizer()
  private let ending = Ending()

  public init() { synthesizer.delegate = ending }

  public func speak(_ sentence: SpokenText) async throws {
    let utterance = try Self.utterance(of: sentence)
    // Whoever was stopped before the first sound says nothing.
    guard !Task.isCancelled else { return }
    await withCheckedContinuation { said in
      ending.next(said)
      synthesizer.speak(utterance)
    }
  }

  public func stopNow() async {
    synthesizer.stopSpeaking(at: .immediate)
    ending.end()
  }

  static func utterance(of sentence: SpokenText) throws -> AVSpeechUtterance {
    let own = sentence.voice.flatMap(AVSpeechSynthesisVoice.init(identifier:))
    guard
      let voice = own ?? AVSpeechSynthesisVoice(language: sentence.locale.identifier(.bcp47))
    else { throw SpeechOutputError.noVoice }
    let utterance = AVSpeechUtterance(string: sentence.text)
    utterance.voice = voice
    utterance.rate = rate(sentence.rate)
    return utterance
  }

  /// The scale of the system is from 0 to 1, with its normal speed in the middle, and grows faster above that.
  static func rate(_ times: Double) -> Float {
    let usual = AVSpeechUtteranceDefaultSpeechRate
    return times <= 1 ? usual * Float(times) : usual + Float(times - 1) * 0.1
  }

  /// Hears when a sentence is over.
  private final class Ending: NSObject, AVSpeechSynthesizerDelegate, Sendable {
    private let waiting = Mutex<CheckedContinuation<Void, Never>?>(nil)

    func next(_ said: CheckedContinuation<Void, Never>) {
      let before = waiting.withLock { waiting in
        defer { waiting = said }
        return waiting
      }
      before?.resume()
    }

    func end() {
      let said = waiting.withLock { waiting in
        defer { waiting = nil }
        return waiting
      }
      said?.resume()
    }

    func speechSynthesizer(_: AVSpeechSynthesizer, didFinish _: AVSpeechUtterance) { end() }
    /// `stopNow` has ended it already. This one may come late, when the next sentence is being said.
    func speechSynthesizer(_: AVSpeechSynthesizer, didCancel _: AVSpeechUtterance) {}
  }
}

public struct InstalledVoices: SystemVoices {
  public init() {}

  public func all() -> [SystemVoice] {
    AVSpeechSynthesisVoice.speechVoices().map { voice in
      SystemVoice(
        id: voice.identifier, name: voice.name, language: voice.language,
        quality: Self.quality(voice.quality), isOdd: Self.isOdd(voice),
        isSomebody: voice.voiceTraits.contains(.isPersonalVoice))
    }
  }

  private static func quality(_ quality: AVSpeechSynthesisVoiceQuality) -> SystemVoice.Quality {
    switch quality {
    case .premium: .premium
    case .enhanced: .enhanced
    default: .plain
    }
  }

  /// Voices made for fun, and those of twenty years ago.
  private static func isOdd(_ voice: AVSpeechSynthesisVoice) -> Bool {
    voice.voiceTraits.contains(.isNoveltyVoice)
      || voice.identifier.contains(".eloquence.")
      || voice.identifier.hasPrefix("com.apple.speech.synthesis.voice.")
  }
}
