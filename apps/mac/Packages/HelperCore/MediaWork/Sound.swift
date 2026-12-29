import AudioToolbox
import Foundation

public enum SoundLimits {
  /// What the recogniser gets: one channel of whole numbers at this rate.
  public static let rate = 16_000
  /// The longest piece of one call, in thousandths of a second.
  public static let piece = 5 * 60 * 1000
  public static let channels: UInt32 = 8
}

/// A piece of a recording as plain samples, and how long the whole of it is, in thousandths of a second.
public struct SoundPiece {
  public let samples: Data
  public let length: Int
}

/// Takes a piece out of a recording or out of the sound of a film. The file is read where it is needed and never as a
/// whole, as it can have a few hundred megabytes. `file` has to be a plain file, open for reading.
public func soundPiece(of file: Int32, from: Int, most: Int) throws -> SoundPiece {
  let source = SoundSource(file)
  let given = Unmanaged.passUnretained(source).toOpaque()
  return try withExtendedLifetime(source) {
    var opened: AudioFileID?
    let read: AudioFile_ReadProc = { given, at, count, into, got in
      let source = Unmanaged<SoundSource>.fromOpaque(given).takeUnretainedValue()
      let bytes = pread(source.file, into, Int(count), off_t(at))
      got.pointee = UInt32(max(0, bytes))
      return bytes < 0 ? kAudioFileUnspecifiedError : noErr
    }
    let size: AudioFile_GetSizeProc = { given in
      Unmanaged<SoundSource>.fromOpaque(given).takeUnretainedValue().size
    }
    guard AudioFileOpenWithCallbacks(given, read, nil, size, nil, 0, &opened) == noErr,
      let opened
    else { throw noSound }
    defer { AudioFileClose(opened) }
    var wrapped: ExtAudioFileRef?
    guard ExtAudioFileWrapAudioFileID(opened, false, &wrapped) == noErr, let wrapped else {
      throw noSound
    }
    defer { ExtAudioFileDispose(wrapped) }
    return try piece(of: wrapped, from: from, most: min(most, SoundLimits.piece))
  }
}

private let noSound = MediaFault(.invalidFile, "there is no sound in it that this Mac can read")

private final class SoundSource {
  let file: Int32
  let size: Int64
  init(_ file: Int32) {
    var facts = stat()
    (self.file, size) = (file, fstat(file, &facts) == 0 ? Int64(facts.st_size) : 0)
  }
}

private func value<T: BitwiseCopyable>(
  _ file: ExtAudioFileRef, _ name: ExtAudioFilePropertyID, _ empty: T
) throws -> T {
  var (found, size) = (empty, UInt32(MemoryLayout<T>.size))
  guard ExtAudioFileGetProperty(file, name, &size, &found) == noErr else { throw noSound }
  return found
}

private func piece(of file: ExtAudioFileRef, from: Int, most: Int) throws -> SoundPiece {
  let own = try value(file, kExtAudioFileProperty_FileDataFormat, AudioStreamBasicDescription())
  let frames = try value(file, kExtAudioFileProperty_FileLengthFrames, Int64(0))
  guard own.mSampleRate >= 1000, own.mSampleRate <= 1_000_000, frames > 0,
    (1...SoundLimits.channels).contains(own.mChannelsPerFrame)
  else { throw noSound }
  let length = Double(frames) / own.mSampleRate * 1000
  guard length < 1e10 else { throw noSound }
  let whole = Int(length)
  guard from < whole else { return SoundPiece(samples: Data(), length: whole) }

  // The channels stay apart here and are mixed below: a converter would take the first one alone.
  let channels = Int(own.mChannelsPerFrame)
  let frame = UInt32(channels * MemoryLayout<Float>.size)
  var plain = AudioStreamBasicDescription(
    mSampleRate: Double(SoundLimits.rate), mFormatID: kAudioFormatLinearPCM,
    mFormatFlags: kAudioFormatFlagsNativeFloatPacked, mBytesPerPacket: frame, mFramesPerPacket: 1,
    mBytesPerFrame: frame, mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 32, mReserved: 0)
  guard
    ExtAudioFileSetProperty(
      file, kExtAudioFileProperty_ClientDataFormat,
      UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &plain) == noErr,
    ExtAudioFileSeek(file, Int64(Double(from) / 1000 * own.mSampleRate)) == noErr
  else { throw noSound }

  let wanted = most * SoundLimits.rate / 1000
  let atOnce = 16_384
  var samples = Data(capacity: wanted * 2)
  var room = [Float](repeating: 0, count: atOnce * channels)
  while samples.count < wanted * 2 {
    var count = UInt32(min(atOnce, wanted - samples.count / 2))
    let status = room.withUnsafeMutableBytes { bytes in
      var list = AudioBufferList(
        mNumberBuffers: 1,
        mBuffers: AudioBuffer(
          mNumberChannels: UInt32(channels), mDataByteSize: count * frame,
          mData: bytes.baseAddress))
      return ExtAudioFileRead(file, &count, &list)
    }
    // A recording that is damaged further on is read up to there.
    guard status == noErr || !samples.isEmpty else { throw noSound }
    guard status == noErr, count > 0 else { break }
    for n in 0..<Int(count) {
      var sum: Float = 0
      for channel in 0..<channels { sum += room[n * channels + channel] }
      let mixed = sum / Float(channels)
      let sample = mixed.isFinite ? Int16(max(-1, min(1, mixed)) * 32_767) : 0
      withUnsafeBytes(of: sample.littleEndian) { samples.append(contentsOf: $0) }
    }
  }
  return SoundPiece(samples: samples, length: whole)
}
