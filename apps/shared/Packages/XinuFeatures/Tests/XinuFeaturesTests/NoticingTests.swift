import Foundation
import Testing
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuFeatures

@MainActor @Suite("phone.noticing") struct NoticingTests {
  private final class Host: NoticingHost {
    var link = LinkState.live
    var kept: JSONObject?
    var sent: [Mutation] = []
    var isSilent = false

    func noticing() async throws -> OwnerStateEntry? {
      kept.map {
        OwnerStateEntry(
          key: "noticing", rev: 1, stateSeq: 1, deviceId: "dev_1", at: 1, value: .object($0))
      }
    }

    func now(_ mutation: Mutation) async throws -> JSONValue {
      if isSilent { throw TransportError.hostSilent }
      sent.append(mutation)
      return .object(mutation.body)
    }
  }

  private let host = Host()

  @Test func itIsOnUntilTheOwnerSaysOtherwise() async {
    let model = NoticingModel(host: host)
    await model.load()
    #expect(model.isOn)
    host.kept = ["on": .bool(false)]
    await model.load()
    #expect(!model.isOn)
  }

  @Test func oneTapIsOneChange() async {
    let model = NoticingModel(host: host)
    await model.turn(true)
    #expect(host.sent.isEmpty)
    await model.turn(false)
    #expect(host.sent.map(\.route) == ["POST /finds/noticing"])
    #expect(host.sent.first?.body == ["on": .bool(false)] && !model.isOn)
  }

  @Test func whatTheMacDidNotTakeIsNotShownAsDone() async {
    let model = NoticingModel(host: host)
    host.isSilent = true
    await model.turn(false)
    #expect(model.isOn && model.problem != nil)
    host.link = .noInternet
    await model.turn(false)
    #expect(model.isOn && host.sent.isEmpty)
  }
}
