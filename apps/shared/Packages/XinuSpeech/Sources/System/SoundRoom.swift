import AVFAudio
import Foundation
import Synchronization
import XinuSpeech

/// Microphone and loudspeaker in one, for a talk in which both are on. The voice of the bot is played by the same engine
/// that listens, so the system knows it and takes it out of what is heard. Everything stays in memory.
public actor SoundRoom {
  enum Problem: Error { case noMicrophone, noSound }

  private static let piece: TimeInterval = 0.05

  /// Whether somebody speaks, for everybody who asks.
  nonisolated let voices = VoiceTold()

  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  /// As the voice that speaks now gives its sound.
  private var form: AVAudioFormat?
  private var hearing: AsyncStream<AVReadOnlyAudioPCMBuffer>.Continuation?
  private var listening: Task<Void, Never>?
  private var watching: Task<Void, Never>?
  private var isHeld = false
  /// What belongs to a sentence that was stopped finds another number here.
  private var turn = 0
  private var ahead: (sentence: SpokenText, sound: AsyncStream<VoiceSound>)?

  public init() {}

  // MARK: The engine

  func open(hearing: AsyncStream<AVReadOnlyAudioPCMBuffer>.Continuation) throws {
    silence()
    self.hearing = hearing
    do { try begin() } catch {
      self.hearing = nil
      silence()
      throw error
    }
  }

  func close() {
    hearing = nil
    stop()
    silence()
    ahead = nil
  }

  private func begin() throws {
    guard let hearing else { throw Problem.noMicrophone }
    let (engine, player) = (AVAudioEngine(), AVAudioPlayerNode())
    try engine.inputNode.setVoiceProcessingEnabled(true)
    // Music that plays beside it stays as loud as it can.
    engine.inputNode.voiceProcessingOtherAudioDuckingConfiguration = .init(
      enableAdvancedDucking: true, duckingLevel: .min)
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: form)
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0,
      let mono = AVAudioFormat(standardFormatWithSampleRate: format.sampleRate, channels: 1)
    else { throw Problem.noMicrophone }
    let (sounds, sound) = AsyncStream<AVReadOnlyAudioPCMBuffer>.makeStream(
      bufferingPolicy: .bufferingNewest(100))
    try engine.inputNode.installAudioTap(
      onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * Self.piece), format: format
    ) { piece, _ in sound.yield(piece) }
    listening = Task { [voices] in
      var level = VoiceLevel()
      for await piece in sounds {
        let samples = VoiceSound.first(of: piece)
        if let one = VoiceSound.buffer(samples, as: mono) { hearing.yield(one) }
        if let isOn = level.take(samples, rate: mono.sampleRate) { voices.tell(isOn) }
      }
    }
    engine.prepare()
    try engine.start()
    (self.engine, self.player) = (engine, player)
    play()
    let changes = NotificationCenter.default
      .notifications(named: .AVAudioEngineConfigurationChange, object: engine).map { _ in }
    watching = Task { for await _ in changes { self.changed() } }
  }

  /// Other headphones, the car, or another microphone. The talk goes on with them, and the sentence that was being spoken
  /// ends here.
  private func changed() {
    guard let engine, !engine.isRunning else { return }
    silence()
    // Whoever listens hears that the sound broke off.
    do { try begin() } catch { hearing?.finish() }
  }

  private func silence() {
    watching?.cancel()
    listening?.cancel()
    engine?.inputNode.removeTap(onBus: 0)
    player?.stop()
    engine?.stop()
    (engine, player, watching, listening) = (nil, nil, nil, nil)
  }

  private func stop() {
    turn += 1
    isHeld = false
    // What still waited to be played is told to be over by this.
    player?.stop()
    play()
  }

  /// A player without an engine that runs ends the whole app.
  private func play() { if engine?.isRunning == true, !isHeld { player?.play() } }
}

extension SoundRoom: SpeechOutput {
  public func prepare(_ sentence: SpokenText) async {
    guard ahead?.sentence != sentence, let sound = try? await VoiceMaker.shared.sound(of: sentence)
    else { return }
    ahead = (sentence, sound)
  }

  public func speak(_ sentence: SpokenText) async throws {
    let mine = turn
    let sound: AsyncStream<VoiceSound>
    if let ahead, ahead.sentence == sentence {
      sound = ahead.sound
    } else {
      sound = try await VoiceMaker.shared.sound(of: sentence)
    }
    ahead = nil
    var last: AVReadOnlyAudioPCMBuffer?
    for await piece in sound {
      guard mine == turn, !Task.isCancelled else { return }
      if form?.sampleRate != piece.rate { try take(rate: piece.rate) }
      guard let form, let buffer = VoiceSound.buffer(piece.samples, as: form) else { continue }
      if let last { player?.scheduleBuffer(last) }
      last = buffer
    }
    guard mine == turn, let last, let player else { return }
    // The last piece tells when it has been heard.
    await withCheckedContinuation { said in
      let once = Once(said)
      player.scheduleBuffer(last, completionCallbackType: .dataPlayedBack) { once.end() }
    }
  }

  private func take(rate: Double) throws {
    guard let form = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1) else {
      throw Problem.noSound
    }
    self.form = form
    guard let engine, let player else { return }
    engine.connect(player, to: engine.mainMixerNode, format: form)
    play()
  }

  public func stopNow() async { stop() }

  public func hold() async {
    isHeld = true
    player?.pause()
  }

  public func goOn() async {
    isHeld = false
    play()
  }
}

/// Ends one wait, once.
private final class Once: Sendable {
  private let waiting: Mutex<CheckedContinuation<Void, Never>?>
  init(_ said: CheckedContinuation<Void, Never>) { waiting = Mutex(said) }
  func end() {
    let said = waiting.withLock { waiting in
      defer { waiting = nil }
      return waiting
    }
    said?.resume()
  }
}

/// Tells everybody who listens whether somebody speaks.
final class VoiceTold: Sendable {
  private let listeners = Mutex<[UUID: AsyncStream<Bool>.Continuation]>([:])

  func tell(_ isOn: Bool) {
    for listener in listeners.withLock({ Array($0.values) }) { listener.yield(isOn) }
  }

  func stream() -> AsyncStream<Bool> {
    let (stream, listener) = AsyncStream<Bool>.makeStream()
    let id = UUID()
    listeners.withLock { $0[id] = listener }
    listener.onTermination = { [weak self] _ in
      _ = self?.listeners.withLock { $0.removeValue(forKey: id) }
    }
    return stream
  }
}
