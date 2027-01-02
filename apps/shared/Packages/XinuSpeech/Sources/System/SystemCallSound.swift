import AVFAudio
import Foundation
import XinuSpeech

/// The loudspeaker and the microphone of the system for one call. While the owner speaks the system takes the call itself
/// out of what the microphone hears.
public actor SystemCallSound: CallSound {
  enum Problem: Error { case noMicrophone, noSound }

  /// What is played ahead of its time, so that a small gap of the network is not heard.
  private static let ahead: Duration = .milliseconds(120)
  /// What would be heard later than this is old.
  private static let most: Duration = .milliseconds(1200)
  private static let piece: TimeInterval = 0.06

  private let audio: any AudioSessionController
  private var engine: AVAudioEngine?
  private var player: AVAudioPlayerNode?
  private var form: AVAudioFormat?
  private var spoken: AsyncStream<Data>.Continuation?
  private var feeding: Task<Void, Never>?
  private var watching: Task<Void, Never>?
  /// When all that waits has been played.
  private var ends = ContinuousClock.now

  public init(_ audio: any AudioSessionController) { self.audio = audio }

  public func listen() async throws {
    endSpeaking()
    silence()
    try await audio.beginCall(speaks: false)
    try begin()
  }

  public func speak() async throws -> AsyncStream<Data> {
    endSpeaking()
    silence()
    try await audio.beginCall(speaks: true)
    let (stream, spoken) = AsyncStream<Data>.makeStream(bufferingPolicy: .bufferingNewest(20))
    self.spoken = spoken
    do { try begin() } catch {
      endSpeaking()
      throw error
    }
    return stream
  }

  public func play(_ piece: Data) {
    guard let player, let form, engine?.isRunning == true else { return }
    let now = ContinuousClock.now
    if ends < now {
      ends = now
      schedule([Float](repeating: 0, count: Self.count(Self.ahead)), in: form, on: player)
    }
    guard ends - now < Self.most else { return }
    schedule(CallPieces.samples(piece), in: form, on: player)
  }

  public func end() async {
    endSpeaking()
    silence()
    await audio.endCall()
  }

  private static func count(_ time: Duration) -> Int {
    Int(time / .milliseconds(1)) * Int(CallPieces.rate) / 1000
  }

  private func schedule(
    _ samples: [Float], in form: AVAudioFormat, on player: AVAudioPlayerNode
  ) {
    let count = AVAudioFrameCount(samples.count)
    guard count > 0, let sound = AVAudioPCMBuffer(pcmFormat: form, frameCapacity: count),
      let room = sound.floatChannelData?[0]
    else { return }
    for (at, sample) in samples.enumerated() { room[at] = sample }
    sound.frameLength = count
    player.scheduleBuffer(sound, at: nil, options: [], completionHandler: nil)
    ends += .seconds(Double(samples.count) / CallPieces.rate)
  }

  // MARK: The engine

  private func begin() throws {
    guard
      let form = AVAudioFormat(standardFormatWithSampleRate: CallPieces.rate, channels: 1)
    else { throw Problem.noSound }
    let (engine, player) = (AVAudioEngine(), AVAudioPlayerNode())
    if spoken != nil { try engine.inputNode.setVoiceProcessingEnabled(true) }
    engine.attach(player)
    engine.connect(player, to: engine.mainMixerNode, format: form)
    if let spoken { try hear(engine, for: spoken) }
    engine.prepare()
    try engine.start()
    player.play()
    (self.engine, self.player, self.form, ends) = (engine, player, form, .now)
    let changes = NotificationCenter.default
      .notifications(named: .AVAudioEngineConfigurationChange, object: engine).map { _ in }
    watching = Task { for await _ in changes { self.changed() } }
  }

  private func hear(_ engine: AVAudioEngine, for spoken: AsyncStream<Data>.Continuation) throws {
    let format = engine.inputNode.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw Problem.noMicrophone }
    let (sounds, sound) = AsyncStream<AVReadOnlyAudioPCMBuffer>.makeStream(
      bufferingPolicy: .bufferingNewest(20))
    try engine.inputNode.installAudioTap(
      onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * Self.piece), format: format
    ) { piece, _ in sound.yield(piece) }
    feeding?.cancel()
    feeding = Task {
      var pieces = CallPieces()
      for await piece in sounds {
        for one in pieces.take(Self.first(of: piece), rate: piece.format.sampleRate) {
          spoken.yield(one)
        }
      }
    }
  }

  /// The first channel is the voice, and the others are what it was taken from.
  private static func first(of piece: AVReadOnlyAudioPCMBuffer) -> [Float] {
    let sound = AVAudioPCMBuffer(copying: piece)
    guard let channel = sound.floatChannelData?[0] else { return [] }
    let (count, step) = (Int(sound.frameLength), sound.stride)
    return (0..<count).map { channel[$0 * step] }
  }

  /// Other headphones, or another microphone. The call goes on with them.
  private func changed() {
    guard let engine, !engine.isRunning else { return }
    silence()
    do { try begin() } catch { endSpeaking() }
  }

  /// Whoever reads the stream hears that the microphone is off.
  private func endSpeaking() {
    spoken?.finish()
    spoken = nil
  }

  private func silence() {
    watching?.cancel()
    feeding?.cancel()
    // Without this even asking for the microphone's place would open it for somebody who only listens.
    if feeding != nil { engine?.inputNode.removeTap(onBus: 0) }
    player?.stop()
    engine?.stop()
    (engine, player, watching, feeding) = (nil, nil, nil, nil)
  }
}
