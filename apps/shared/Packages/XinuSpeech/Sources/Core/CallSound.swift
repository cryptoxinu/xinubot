import Foundation

/// The sound of one call on this device: what is heard of it, and what the owner says into it. All of it stays in memory,
/// and goes to the owner's own Mac and nowhere else. It is 16-bit samples, 16,000 a second, one channel, the lower byte
/// first.
public protocol CallSound: Sendable {
  /// The call can be heard, and the microphone is off.
  func listen() async throws
  /// Opens the microphone too, and gives what it hears, until `listen` or `end`.
  func speak() async throws -> AsyncStream<Data>
  /// One piece of what is said there. What would come too late is left out.
  func play(_ piece: Data) async
  func end() async
}

/// Makes what a microphone gives into the form of a call, whatever its rate. Each new sample is the mean of the time that it
/// stands for, so nothing above the voice comes back as a whistle.
public struct CallPieces: Sendable {
  public static let rate = 16_000.0
  /// A fifth of a second. A message takes no more than a quarter.
  public static let longest = 6_400

  /// How much of the next sample is there already, and what it adds up to so far.
  private var filled = 0.0
  private var sum = 0.0

  public init() {}

  public mutating func take(_ samples: [Float], rate: Double) -> [Data] {
    guard rate > 0 else { return [] }
    let whole = rate / Self.rate
    var bytes = Data()
    for sample in samples {
      var rest = 1.0
      // At a lower rate one sample of the microphone makes more than one of the call.
      while filled + rest >= whole {
        let part = whole - filled
        write((sum + Double(sample) * part) / whole, to: &bytes)
        rest -= part
        (sum, filled) = (0, 0)
      }
      sum += Double(sample) * rest
      filled += rest
    }
    return stride(from: 0, to: bytes.count, by: Self.longest).map {
      bytes.subdata(in: $0..<min($0 + Self.longest, bytes.count))
    }
  }

  private func write(_ value: Double, to bytes: inout Data) {
    let word = Int16(max(-1, min(1, value)) * Double(Int16.max)).littleEndian
    withUnsafeBytes(of: word) { bytes.append(contentsOf: $0) }
  }

  /// The way back, for a loudspeaker.
  public static func samples(_ piece: Data) -> [Float] {
    let bytes = [UInt8](piece)
    return stride(from: 0, to: bytes.count - 1, by: 2).map {
      let word = Int16(bitPattern: UInt16(bytes[$0]) | UInt16(bytes[$0 + 1]) << 8)
      return Float(word) / Float(Int16.max)
    }
  }
}
