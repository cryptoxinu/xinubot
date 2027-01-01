/// Whether somebody speaks, by how loud it is against the room. It says so before a word is known, and it is what
/// lets a bot fall silent at once.
public struct VoiceLevel: Sendable {
  public private(set) var isOn = false
  /// How loud the room is by itself.
  private var room = 0.004
  /// For how long it has been otherwise than `isOn` says.
  private var lasts = 0.0

  /// A knock is shorter, and a breath between two words too.
  private static let begins = 0.12
  private static let ends = 0.4
  /// Nothing below this is a voice, however quiet the room is.
  private static let quietest = 0.012

  public init() {}

  /// Returns what is so now, when it has changed.
  public mutating func take(_ samples: [Float], rate: Double) -> Bool? {
    guard rate > 0, !samples.isEmpty else { return nil }
    let sum = samples.reduce(0.0) { $0 + Double($1) * Double($1) }
    let loud = (sum / Double(samples.count)).squareRoot()
    let time = Double(samples.count) / rate
    let isVoice = loud > max(Self.quietest, room * (isOn ? 2 : 4))
    // It follows the room within a second. A voice in it hardly counts, but a fan that is switched on does in the end.
    room += (loud - room) * min(1, isVoice ? time / 50 : time)
    lasts = isVoice == isOn ? 0 : lasts + time
    guard lasts >= (isOn ? Self.ends : Self.begins) else { return nil }
    (isOn, lasts) = (isVoice, 0)
    return isVoice
  }

  /// Whether somebody spoke anywhere in this piece, which has `SoundPiece.rate`.
  public mutating func wasOn(_ samples: [Int16]) -> Bool {
    let step = SoundPiece.rate / 20
    var wasOn = isOn
    for start in stride(from: 0, to: samples.count, by: step) {
      let part = samples[start..<min(start + step, samples.count)]
      _ = take(part.map { Float($0) / Float(Int16.max) }, rate: Double(SoundPiece.rate))
      wasOn = wasOn || isOn
    }
    return wasOn
  }
}
