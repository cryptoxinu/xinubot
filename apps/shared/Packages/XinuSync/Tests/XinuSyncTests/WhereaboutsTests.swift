import Foundation
import Synchronization
import Testing
import XinuPlatform
import XinuProtocol

@testable import XinuSync

private struct Told: Whereabouts {
  let place: Here?
  let asked = Asked()
  func now() async -> Here? {
    asked.count.withLock { $0 += 1 }
    return place
  }
}
private final class Asked: Sendable { let count = Mutex(0) }

/// The Mac asks where the phone is, and the phone answers that one question.
@MainActor @Suite(.timeLimit(.minutes(5))) struct WhereaboutsTests {
  private final class Heard: Sendable { let answers = Mutex<[JSONObject]>([]) }

  private func answers(_ told: Told?, to askId: String) async throws -> [JSONObject] {
    let (daemon, heard) = (FakeDaemon(), Heard())
    await daemon.turn {
      $0.beside = { method, path, fields in
        guard method == "POST", path == "/place/answers" else { return nil }
        heard.answers.withLock { $0.append(fields) }
        return Data("{}".utf8)
      }
    }
    let device = try await Device(
      daemon, id: "dev_01JZ0000000000000000000001", whereabouts: told)
    _ = try await device.open()
    #expect(told?.asked.count.withLock { $0 } ?? 0 == 0, "nobody looks for it before it is asked")
    await daemon.say(LiveFrame(payload: .placeAsked(PlaceAsked(askId: askId))))
    try await eventually("the phone answers") { heard.answers.withLock { !$0.isEmpty } }
    return heard.answers.withLock { $0 }
  }

  @Test func itSaysARoundedPlaceOnce() async throws {
    let told = Told(place: Here(lat: 51.537_391, lon: -0.141_827))
    let answers = try await answers(told, to: "ask-1")
    #expect(
      answers == [
        [
          "askId": .string("ask-1"),
          "place": .object(["lat": .number(51.537), "lon": .number(-0.142)]),
        ]
      ])
    #expect(told.asked.count.withLock { $0 } == 1)
  }

  @Test(arguments: [false, true])
  func withoutAPlaceItSaysSoAtOnce(_ canLook: Bool) async throws {
    let answers = try await answers(canLook ? Told(place: nil) : nil, to: "ask-2")
    #expect(answers == [["askId": .string("ask-2")]])
  }
}
