import Darwin
import Testing

@testable import MacCore
@testable import OwnMac

@Suite("card.answers_nothing") struct CardTests {
  @Test func everyFrameIsCountedAndNoneIsAnswered() throws {
    let card = try SilentCard()
    let everybody: [UInt8] = [255, 255, 255, 255, 255, 255]
    let guest: [UInt8] = [2, 0, 0, 0, 0, 1]
    /// Who has this address, a request for an address, a packet to the internet, and no frame at all.
    let frames: [[UInt8]] = [
      everybody + guest + [8, 6, 0, 1, 8, 0, 6, 4, 0, 1] + guest + [192, 0, 2, 2]
        + [0, 0, 0, 0, 0, 0, 192, 0, 2, 1],
      everybody + guest + [8, 0, 0x45, 0] + [UInt8](repeating: 17, count: 300),
      everybody + guest + [8, 0, 0x45, 0] + [UInt8](repeating: 6, count: 1500),
      [1],
    ]
    for frame in frames { #expect(write(card.guestDescriptor, frame, frame.count) == frame.count) }
    card.settle()
    #expect(card.frames == frames.count)
    var byte: UInt8 = 0
    #expect(recv(card.guestDescriptor, &byte, 1, MSG_DONTWAIT) == -1 && errno == EAGAIN)
  }

  @Test func aFloodIsThrownAwayAndTheCardGoesOn() throws {
    let card = try SilentCard()
    let frame = [UInt8](repeating: 7, count: 1500)
    var sent = 0
    for _ in 0..<20_000 where send(card.guestDescriptor, frame, frame.count, MSG_DONTWAIT) > 0 {
      sent += 1
    }
    card.settle()
    #expect(card.frames == sent && sent > 0)
    #expect(write(card.guestDescriptor, frame, frame.count) == frame.count)
    card.settle()
    #expect(card.frames == sent + 1)
  }
}
