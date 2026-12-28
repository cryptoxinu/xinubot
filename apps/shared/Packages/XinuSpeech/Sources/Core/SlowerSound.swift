/// Sound of any rate, made into that of a meeting. Between two samples it draws a line, and before that it evens out what
/// the lower rate cannot hold, which is enough for speech.
public struct SlowerSound: Sendable {
  private var rate = 0.0
  /// Where the next sample lies, counted from the first of those that come.
  private var place = 0.0
  private var last: Float = 0
  /// Two of them one after the other.
  private var smooth: (Float, Float) = (0, 0)

  public init() {}

  public mutating func take(_ samples: [Float], rate: Double) -> [Int16] {
    guard rate > 0, !samples.isEmpty else { return [] }
    if rate != self.rate { (self.rate, place, last, smooth) = (rate, 0, 0, (0, 0)) }
    let step = rate / Double(SoundPiece.rate)
    // Nearly everything of a voice is below 7000 a second.
    let share = Float(step > 1 ? min(1, 2 * 3.14159 * 7000 / (rate + 2 * 3.14159 * 7000)) : 1)
    var made: [Int16] = []
    made.reserveCapacity(Int(Double(samples.count) / step) + 1)
    for (index, sample) in samples.enumerated() {
      smooth.0 += (sample - smooth.0) * share
      smooth.1 += (smooth.0 - smooth.1) * share
      while place <= Double(index) {
        let part = Float(place - Double(index - 1))
        let value = last + (smooth.1 - last) * part
        made.append(Int16(max(-1, min(1, value)) * Float(Int16.max)))
        place += step
      }
      last = smooth.1
    }
    place -= Double(samples.count)
    return made
  }
}
