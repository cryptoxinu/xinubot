#if os(macOS)
  import AVFAudio
  import CoreAudio
  import Foundation
  import XinuSpeech

  /// The microphone, and beside it what the Mac plays, for as long as a meeting goes on. It hands on what it hears and
  /// keeps nothing.
  public actor SystemMeetingSource: MeetingSource {
    enum Problem: Error { case noMicrophone, noFormat }

    private static let piece: TimeInterval = 0.2

    private var engine: AVAudioEngine?
    private var tap: MacSoundTap?
    private var sound: AsyncStream<SoundChunk>.Continuation?
    private var wants: Set<HeardBy> = []
    private var watching: [Task<Void, Never>] = []
    /// It listens all day for a name. Then it is no reason for the Mac to stay awake, and headphones that the owner wears
    /// go on sounding well: with their own microphone in use they would sound like a telephone.
    private let isInBackground: Bool

    public init(isInBackground: Bool = false) { self.isInBackground = isInBackground }

    public func start(_ sources: Set<HeardBy>) async throws -> AsyncStream<SoundChunk> {
      await stop()
      if isInBackground { SoundDevices.letMacSleep(true) }
      let (sounds, sound) = AsyncStream<SoundChunk>.makeStream()
      (self.sound, wants) = (sound, sources)
      do { try listen() } catch {
        await stop()
        throw error
      }
      // Without the sound of the Mac the meeting is still taken.
      if sources.contains(.mac) { tapAgain() }
      return sounds
    }

    public func stop() async {
      silence()
      tap = nil
      if isInBackground, sound != nil { SoundDevices.letMacSleep(false) }
      sound?.finish()
      (sound, wants) = (nil, [])
    }

    private func listen() throws {
      guard let sound else { return }
      let engine = AVAudioEngine()
      if isInBackground, let own = SoundDevices.instead() {
        // Without that it is the usual microphone.
        try? engine.inputNode.auAudioUnit.setDeviceID(own)
      }
      let format = engine.inputNode.outputFormat(forBus: 0)
      guard format.sampleRate > 0, format.channelCount > 0 else { throw Problem.noMicrophone }
      let (pieces, piece) = AsyncStream<(AVReadOnlyAudioPCMBuffer, Date)>.makeStream()
      try engine.inputNode.installAudioTap(
        onBus: 0, bufferSize: AVAudioFrameCount(format.sampleRate * Self.piece), format: format
      ) { buffer, _ in piece.yield((buffer, Date())) }
      watching.append(
        Task {
          var slower = SlowerSound()
          for await (piece, ended) in pieces {
            let samples = slower.take(VoiceSound.first(of: piece), rate: piece.format.sampleRate)
            sound.yield(SoundChunk(who: .room, samples: samples, ended: ended))
          }
        })
      engine.prepare()
      try engine.start()
      self.engine = engine
      let changes = NotificationCenter.default
        .notifications(named: .AVAudioEngineConfigurationChange, object: engine).map { _ in }
      watching.append(Task { for await _ in changes { self.changed() } })
    }

    /// Another microphone, other headphones. It goes on with them, or whoever listens hears that it broke off.
    private func changed() {
      guard engine != nil else { return }
      silence()
      do {
        try listen()
        if wants.contains(.mac) { tapAgain() }
      } catch { sound?.finish() }
    }

    private func tapAgain() {
      tap = nil
      guard let sound else { return }
      let (pieces, piece) = AsyncStream<(MacSoundTap.Piece, Date)>.makeStream()
      tap = try? MacSoundTap { piece.yield(($0, Date())) }
      watching.append(
        Task {
          var slower = SlowerSound()
          for await (piece, ended) in pieces {
            let samples = slower.take(piece.samples, rate: piece.rate)
            sound.yield(SoundChunk(who: .mac, samples: samples, ended: ended))
          }
        })
      // The loudspeaker gives the tap its time, so with another one it is made anew.
      let changes = MacSoundTap.outputs()
      watching.append(
        Task {
          for await _ in changes { return self.outputChanged() }
        })
    }

    private func outputChanged() { if wants.contains(.mac), sound != nil { tapAgain() } }

    private func silence() {
      for task in watching { task.cancel() }
      watching = []
      engine?.inputNode.removeTap(onBus: 0)
      engine?.stop()
      engine = nil
    }
  }

  /// What the Mac says of its microphones.
  enum SoundDevices {
    private static let system = AudioObjectID(kAudioObjectSystemObject)

    /// Whether the Mac may fall asleep while this app hears the microphone. It holds for the whole app.
    static func letMacSleep(_ may: Bool) {
      var address = address(kAudioHardwarePropertySleepingIsAllowed)
      var value: UInt32 = may ? 1 : 0
      AudioObjectSetPropertyData(
        system, &address, 0, nil, UInt32(MemoryLayout<UInt32>.size), &value)
    }

    /// The microphone in the Mac itself while the usual one is that of headphones over Bluetooth. Nil: the usual one.
    static func instead() -> AudioObjectID? {
      guard let usual = number(kAudioHardwarePropertyDefaultInputDevice, of: system),
        let way = number(kAudioDevicePropertyTransportType, of: usual),
        [kAudioDeviceTransportTypeBluetooth, kAudioDeviceTransportTypeBluetoothLE].contains(way)
      else { return nil }
      return devices().first {
        number(kAudioDevicePropertyTransportType, of: $0) == kAudioDeviceTransportTypeBuiltIn
          && hasInput($0)
      }
    }

    private static func address(
      _ what: AudioObjectPropertySelector,
      _ scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal
    ) -> AudioObjectPropertyAddress {
      AudioObjectPropertyAddress(
        mSelector: what, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    }

    private static func number(
      _ what: AudioObjectPropertySelector, of object: AudioObjectID
    ) -> UInt32? {
      var address = address(what)
      var value: UInt32 = 0
      var size = UInt32(MemoryLayout<UInt32>.size)
      let status = AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value)
      return status == noErr ? value : nil
    }

    private static func devices() -> [AudioObjectID] {
      var address = address(kAudioHardwarePropertyDevices)
      var size: UInt32 = 0
      guard AudioObjectGetPropertyDataSize(system, &address, 0, nil, &size) == noErr, size > 0
      else { return [] }
      var all = [AudioObjectID](
        repeating: kAudioObjectUnknown, count: Int(size) / MemoryLayout<AudioObjectID>.size)
      let status = AudioObjectGetPropertyData(system, &address, 0, nil, &size, &all)
      return status == noErr ? all : []
    }

    private static func hasInput(_ device: AudioObjectID) -> Bool {
      var address = address(kAudioDevicePropertyStreams, kAudioObjectPropertyScopeInput)
      var size: UInt32 = 0
      return AudioObjectGetPropertyDataSize(device, &address, 0, nil, &size) == noErr && size > 0
    }
  }

  /// What every other app plays, as the owner hears it. macOS asks them once whether this app may.
  final class MacSoundTap: Sendable {
    struct Problem: Error { let status: OSStatus }
    struct Piece: Sendable {
      let samples: [Float]
      let rate: Double
    }

    private static let system = AudioObjectID(kAudioObjectSystemObject)
    private static let line = DispatchQueue(
      label: "dev.example.xinubot.meeting", qos: .userInitiated)

    private let tap: AudioObjectID
    private let device: AudioObjectID
    nonisolated(unsafe) private let reading: AudioDeviceIOProcID?

    init(_ take: @escaping @Sendable (Piece) -> Void) throws {
      // The voice of a bot is no part of the meeting.
      let own = Self.process(ProcessInfo.processInfo.processIdentifier)
      let wish = CATapDescription(monoGlobalTapButExcludeProcesses: own.map { [$0] } ?? [])
      wish.isPrivate = true
      var tap = AudioObjectID(kAudioObjectUnknown)
      try Self.check(AudioHardwareCreateProcessTap(wish, &tap))
      var device = AudioObjectID(kAudioObjectUnknown)
      var reading: AudioDeviceIOProcID?
      do {
        let output = try Self.uid(of: Self.output())
        let parts: [String: Any] = [
          kAudioAggregateDeviceNameKey: "Xinu Bot Meeting",
          kAudioAggregateDeviceUIDKey: UUID().uuidString,
          kAudioAggregateDeviceMainSubDeviceKey: output,
          kAudioAggregateDeviceIsPrivateKey: true,
          kAudioAggregateDeviceIsStackedKey: false,
          kAudioAggregateDeviceTapAutoStartKey: true,
          kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: output]],
          kAudioAggregateDeviceTapListKey: [
            [
              kAudioSubTapDriftCompensationKey: true,
              kAudioSubTapUIDKey: wish.uuid.uuidString,
            ]
          ],
        ]
        try Self.check(AudioHardwareCreateAggregateDevice(parts as CFDictionary, &device))
        let form = try Self.form(of: tap)
        let (rate, channels) = (form.mSampleRate, max(1, Int(form.mChannelsPerFrame)))
        guard form.mFormatFlags & kAudioFormatFlagIsFloat != 0, rate > 0 else {
          throw Problem(status: kAudioHardwareUnsupportedOperationError)
        }
        try Self.check(
          AudioDeviceCreateIOProcIDWithBlock(&reading, device, Self.line) { _, input, _, _, _ in
            let buffers = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: input))
            // The tap comes after what the loudspeaker itself may have as an input.
            guard let buffer = buffers.last, let data = buffer.mData else { return }
            let floats = data.assumingMemoryBound(to: Float.self)
            let step = max(1, Int(buffer.mNumberChannels), channels)
            let count = Int(buffer.mDataByteSize) / MemoryLayout<Float>.size
            take(
              Piece(samples: stride(from: 0, to: count, by: step).map { floats[$0] }, rate: rate))
          })
        try Self.check(AudioDeviceStart(device, reading))
      } catch {
        Self.end(tap, device, reading)
        throw error
      }
      (self.tap, self.device, self.reading) = (tap, device, reading)
    }

    deinit { Self.end(tap, device, reading) }

    private static func end(
      _ tap: AudioObjectID, _ device: AudioObjectID, _ reading: AudioDeviceIOProcID?
    ) {
      if let reading {
        AudioDeviceStop(device, reading)
        AudioDeviceDestroyIOProcID(device, reading)
      }
      if device != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(device) }
      if tap != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tap) }
    }

    /// Says each time that the sound comes out somewhere else.
    static func outputs() -> AsyncStream<Void> {
      let (stream, change) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
      var address = address(kAudioHardwarePropertyDefaultOutputDevice)
      let said: AudioObjectPropertyListenerBlock = { _, _ in change.yield() }
      AudioObjectAddPropertyListenerBlock(system, &address, line, said)
      // A block that has nobody to tell does nothing, and there are as many as the owner changed their headphones.
      return stream
    }

    // MARK: Asking the system

    private static func check(_ status: OSStatus) throws {
      guard status == noErr else { throw Problem(status: status) }
    }
    private static func address(_ what: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
      AudioObjectPropertyAddress(
        mSelector: what, mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain)
    }

    private static func process(_ pid: pid_t) -> AudioObjectID? {
      var address = address(kAudioHardwarePropertyTranslatePIDToProcessObject)
      var (pid, found) = (pid, AudioObjectID(kAudioObjectUnknown))
      var size = UInt32(MemoryLayout<AudioObjectID>.size)
      let status = AudioObjectGetPropertyData(
        system, &address, UInt32(MemoryLayout<pid_t>.size), &pid, &size, &found)
      return status == noErr && found != kAudioObjectUnknown ? found : nil
    }

    private static func output() throws -> AudioObjectID {
      var address = address(kAudioHardwarePropertyDefaultSystemOutputDevice)
      var device = AudioObjectID(kAudioObjectUnknown)
      var size = UInt32(MemoryLayout<AudioObjectID>.size)
      try check(AudioObjectGetPropertyData(system, &address, 0, nil, &size, &device))
      return device
    }

    private static func uid(of device: AudioObjectID) throws -> String {
      var address = address(kAudioDevicePropertyDeviceUID)
      var value: Unmanaged<CFString>?
      var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
      try check(AudioObjectGetPropertyData(device, &address, 0, nil, &size, &value))
      guard let value else { throw Problem(status: kAudioHardwareBadDeviceError) }
      return value.takeRetainedValue() as String
    }

    private static func form(of tap: AudioObjectID) throws -> AudioStreamBasicDescription {
      var address = address(kAudioTapPropertyFormat)
      var form = AudioStreamBasicDescription()
      var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
      try check(AudioObjectGetPropertyData(tap, &address, 0, nil, &size, &form))
      return form
    }
  }
#endif
