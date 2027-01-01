import Foundation
import Testing
import XinuSpeech

/// What a microphone gives becomes what a call takes, whatever the microphone.
@Suite struct CallPiecesTests {
  private func tone(_ hertz: Double, rate: Double, seconds: Double) -> [Float] {
    (0..<Int(rate * seconds)).map { Float(sin(2 * .pi * hertz * Double($0) / rate) * 0.5) }
  }

  @Test(arguments: [8_000.0, 16_000, 24_000, 44_100, 48_000])
  func itLastsAsLongAsItWasSpoken(rate: Double) {
    var pieces = CallPieces()
    let sound = tone(300, rate: rate, seconds: 1)
    var bytes = 0
    // As a tap gives it, in parts that do not fit the rate.
    for start in stride(from: 0, to: sound.count, by: 1_111) {
      let part = Array(sound[start..<min(start + 1_111, sound.count)])
      bytes += pieces.take(part, rate: rate).map(\.count).reduce(0, +)
    }
    #expect(abs(bytes - 32_000) <= 4)
  }

  @Test func aVoiceStaysAndAWhistleAboveItGoes() {
    func loudness(_ hertz: Double) -> Float {
      var pieces = CallPieces()
      let all = pieces.take(tone(hertz, rate: 48_000, seconds: 0.5), rate: 48_000)
        .flatMap(CallPieces.samples)
      return (all.map { $0 * $0 }.reduce(0, +) / Float(all.count)).squareRoot()
    }
    #expect(loudness(300) > 0.33 && loudness(300) < 0.37)
    #expect(loudness(16_000) < 0.02)
  }

  @Test func noPieceIsLongerThanAMessageTakes() {
    var pieces = CallPieces()
    let all = pieces.take([Float](repeating: 2, count: 48_000), rate: 48_000)
    #expect(all.allSatisfy { $0.count <= CallPieces.longest && $0.count.isMultiple(of: 2) })
    // Louder than loud does not turn over into its opposite.
    #expect(all.flatMap(CallPieces.samples).allSatisfy { $0 == 1 })
    #expect(pieces.take([1], rate: 0).isEmpty)
  }

  @Test func theLowerByteComesFirst() {
    #expect(CallPieces.samples(Data([0xFF, 0x7F, 0x01, 0x80, 0x00])) == [1, -1])
  }
}
