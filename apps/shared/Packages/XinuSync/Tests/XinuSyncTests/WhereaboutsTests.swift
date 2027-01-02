import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuSync

/// The Mac asks where the phone is, and the phone answers that one question.
@MainActor @Suite(.timeLimit(.minutes(5))) struct WhereaboutsTests {
  private final class Heard: Sendable { let answers = Mutex<[JSONObject]>([]) }

  /// `isSigned`: the owner lets the phone say it.
  private func answers(_ here: Here?, isSigned: Bool = true) async throws -> [JSONObject] {
    let (daemon, heard) = (FakeDaemon(), Heard())
    await daemon.turn {
      $0.beside = { method, path, fields in
        guard method == "POST", path == "/place/answers" else { return nil }
        heard.answers.withLock { $0.append(fields) }
        return Data("{}".utf8)
      }
    }
    let device = try await Device(
      daemon, id: "dev_01JZ0000000000000000000001", clock: ContinuousClock())
    device.whereabouts.place = here
    let workspace = try await device.open()
    if isSigned {
      #expect(await workspace.nearMe.mayAsk())
      try await workspace.allowNearMe()
    }
    #expect(device.whereabouts.looks == 0, "nobody looks for it before it is asked")
    await daemon.askPlace("ask-1", for: .places)
    try await eventually("the phone answers") { heard.answers.withLock { !$0.isEmpty } }
    #expect(device.whereabouts.looks == (isSigned ? 1 : 0))
    return heard.answers.withLock { $0 }
  }

  @Test func itSaysARoundedPlaceOnce() async throws {
    let answers = try await answers(Here(lat: 51.537_391, lon: -0.141_827, accuracy: 40))
    #expect(
      answers == [
        [
          "askId": .string("ask-1"),
          "place": .object(["lat": .number(51.54), "lon": .number(-0.14)]),
        ]
      ])
  }

  @Test(arguments: [false, true])
  func withoutAPlaceItSaysSoAtOnce(_ isSigned: Bool) async throws {
    #expect(try await answers(nil, isSigned: isSigned) == [["askId": .string("ask-1")]])
  }
}
