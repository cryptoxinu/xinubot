import AVFAudio
import Foundation
import XinuSpeech

/// A piece of a spoken sentence, one channel.
public struct VoiceSound: Sendable {
  let samples: [Float]
  let rate: Double

  /// The first channel is the voice. Others are what it was taken from.
  public static func first(of piece: AVReadOnlyAudioPCMBuffer) -> [Float] {
    first(of: AVAudioPCMBuffer(copying: piece))
  }

  static func first(of piece: AVAudioPCMBuffer) -> [Float] {
    let (count, step) = (Int(piece.frameLength), piece.stride)
    if let floats = piece.floatChannelData?[0] { return (0..<count).map { floats[$0 * step] } }
    if let words = piece.int16ChannelData?[0] {
      return (0..<count).map { Float(words[$0 * step]) / Float(Int16.max) }
    }
    return []
  }

  static func buffer(_ samples: [Float], as form: AVAudioFormat) -> AVReadOnlyAudioPCMBuffer? {
    let count = AVAudioFrameCount(samples.count)
    guard count > 0, let sound = AVAudioPCMBuffer(pcmFormat: form, frameCapacity: count),
      let room = sound.floatChannelData?[0]
    else { return nil }
    for (at, sample) in samples.enumerated() { room[at] = sample }
    sound.frameLength = count
    return AVReadOnlyAudioPCMBuffer(copying: sound)
  }
}

/// Lets the voices of the system speak into memory, where the engine that also listens can play them.
@MainActor
final class VoiceMaker {
  static let shared = VoiceMaker()

  /// Each speaks one sentence. It lives until that is over.
  private var speaking: [UUID: AVSpeechSynthesizer] = [:]

  func sound(of sentence: SpokenText) throws -> AsyncStream<VoiceSound> {
    let utterance = try SystemSpeechOutput.utterance(of: sentence)
    let (stream, sound) = AsyncStream<VoiceSound>.makeStream()
    let id = UUID()
    let synthesizer = AVSpeechSynthesizer()
    speaking[id] = synthesizer
    sound.onTermination = { _ in Task { @MainActor in self.end(id) } }
    // Into memory, not into a file: `toBufferCallback` hands over each piece as soon as it is there.
    synthesizer.write(utterance, toBufferCallback: Self.taking(sound))
    return stream
  }

  /// The system calls back wherever it likes, so this belongs to no actor.
  private nonisolated static func taking(
    _ sound: AsyncStream<VoiceSound>.Continuation
  ) -> AVSpeechSynthesizer.BufferCallback {
    { piece in
      // An empty one is the end.
      guard let piece = piece as? AVAudioPCMBuffer, piece.frameLength > 0 else {
        return sound.finish()
      }
      sound.yield(
        VoiceSound(samples: VoiceSound.first(of: piece), rate: piece.format.sampleRate))
    }
  }

  private func end(_ id: UUID) {
    speaking.removeValue(forKey: id)?.stopSpeaking(at: .immediate)
  }
}
