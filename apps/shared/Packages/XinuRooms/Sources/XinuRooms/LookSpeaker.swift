import AVFAudio

/// Where the sound of a look goes.
@MainActor
protocol LookSound {
  /// 16 bits a sample, little-endian, one channel, 16,000 samples a second.
  func play(_ samples: Data)
  func stop()
}

/// The speaker of this device. It starts with the first sound and lets go of it when the look is over.
@MainActor
final class LookSpeaker: LookSound {
  private var running: (engine: AVAudioEngine, node: AVAudioPlayerNode)?
  private static let format = AVAudioFormat(standardFormatWithSampleRate: 16_000, channels: 1)

  func play(_ samples: Data) {
    let count = samples.count / 2
    guard count > 0, let format = Self.format, let node = started(format),
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
      let out = buffer.floatChannelData?[0]
    else { return }
    buffer.frameLength = AVAudioFrameCount(count)
    samples.withUnsafeBytes { bytes in
      for index in 0..<count {
        let sample = bytes.loadUnaligned(fromByteOffset: index * 2, as: Int16.self)
        out[index] = Float(Int16(littleEndian: sample)) / 32_768
      }
    }
    node.scheduleBuffer(buffer, completionHandler: nil)
  }

  func stop() {
    running?.node.stop()
    running?.engine.stop()
    running = nil
  }

  /// Nil where this device has nothing to play on. The picture goes on without it.
  private func started(_ format: AVAudioFormat) -> AVAudioPlayerNode? {
    if let running { return running.node }
    let (engine, node) = (AVAudioEngine(), AVAudioPlayerNode())
    engine.attach(node)
    engine.connect(node, to: engine.mainMixerNode, format: format)
    guard (try? engine.start()) != nil else { return nil }
    node.play()
    running = (engine, node)
    return node
  }
}
