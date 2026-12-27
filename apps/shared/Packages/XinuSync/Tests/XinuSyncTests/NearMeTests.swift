import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuSigning

@testable import XinuSync

extension Workspace {
  func allowNearMe() async throws {
    let body = OwnerPlace(expiresAt: 0, epoch: 0, deviceId: "", nonce: "")
    try await submit(.ownerPlace(body), reason: "Say roughly where this phone is")
  }
}

/// The phone says where it is for one question at a time, rounded by itself, and only while the owner is there.
@MainActor @Suite(.timeLimit(.minutes(5))) struct NearMeTests {
  private let daemon = FakeDaemon()

  /// Its clock is a real one: with a quick one nobody has touched the app for a minute at once.
  private func device() async throws -> Device {
    try await Device(daemon, id: "dev_1", clock: ContinuousClock())
  }

  /// A phone that the owner lets say it.
  private func allowed() async throws -> (Device, Workspace) {
    let device = try await device()
    let workspace = try await device.open()
    #expect(await workspace.nearMe.mayAsk())
    try await workspace.allowNearMe()
    return (device, workspace)
  }

  private func answers(_ count: Int) async throws -> [PlaceAnswer] {
    try await eventually("\(count) answers") { await daemon.ownerPlace.answers.count >= count }
    return await daemon.ownerPlace.answers
  }

  @Test func offUntilTheOwnerSignsIt() async throws {
    let device = try await device()
    device.whereabouts.access = .allowed
    let workspace = try await device.open()
    let nearMe = workspace.nearMe
    #expect(!nearMe.isOn)
    // The yes of the system alone is none, and the bot is told at once that it need not wait.
    await daemon.askPlace("one", for: .weather)
    #expect(try await answers(1) == [PlaceAnswer(askId: "one")])
    #expect(device.whereabouts.looks == 0)

    try await workspace.allowNearMe()
    #expect(nearMe.isOn)
    #expect(await daemon.ownerPlace.phones == ["dev_1"])
    #expect(try device.identities.identity()?.nearMe == true)
    await daemon.askPlace("two", for: .weather)
    #expect(
      try await answers(2).last
        == PlaceAnswer(askId: "two", place: PhonePoint(lat: -43.9, lon: -173.4)))
  }

  @Test func thePhoneRoundsByWhatItIsFor() async throws {
    let (device, _) = try await allowed()
    await daemon.askPlace("sky", for: .weather)
    await daemon.askPlace("coffee", for: .places)
    await daemon.askPlace("new", for: .unknown("route"))
    let said = try await answers(3).sorted { $0.askId < $1.askId }
    #expect(
      said == [
        PlaceAnswer(askId: "coffee", place: PhonePoint(lat: -43.88, lon: -173.38)),
        PlaceAnswer(askId: "new"),
        PlaceAnswer(askId: "sky", place: PhonePoint(lat: -43.9, lon: -173.4)),
      ])
    #expect(device.whereabouts.looks == 2)
  }

  @Test func whatIsTooRoughIsNotSaid() {
    let here = { (accuracy: Double) in Here(lat: 0.04, lon: 179.996, accuracy: accuracy) }
    #expect(here(100).rounded(for: .places) == PhonePoint(lat: 0.04, lon: 180))
    #expect(here(100).rounded(for: .weather) == PhonePoint(lat: 0, lon: 180))
    // With "Precise Location" off the system names a place some kilometres away.
    #expect(here(6000).rounded(for: .places) == nil)
    #expect(here(6000).rounded(for: .weather) != nil)
    // So the system says that it does not know.
    #expect(here(-1).rounded(for: .weather) == nil)
  }

  @Test func aQuestionIsGoodForOneAnswer() async throws {
    let (device, _) = try await allowed()
    await daemon.askPlace("one", for: .weather)
    _ = try await answers(1)
    await daemon.askPlace("one", for: .weather)
    await daemon.askPlace("two", for: .weather)
    #expect(try await answers(2).map(\.askId) == ["one", "two"])
    #expect(device.whereabouts.looks == 2)
  }

  @Test func whoeverHasLeftTheAppSaysNothing() async throws {
    let (device, workspace) = try await allowed()
    device.whereabouts.isSlow = true
    await daemon.askPlace("during", for: .weather)
    try await eventually("it looks") { device.whereabouts.looks == 1 }
    await workspace.left()
    try await eventually("it stops looking") { device.whereabouts.stops == 1 }
    let late = PlaceAsked(
      askId: "away", runId: "run_01JZ0000000000000000000001", purpose: .weather, revision: 1,
      until: 5000)
    await workspace.nearMe.answer(late, at: 0)
    // Back again, and what was open before stays without an answer.
    await workspace.touched()
    device.whereabouts.isSlow = false
    await daemon.askPlace("back", for: .weather)
    let said = try await answers(1)
    #expect(said == [PlaceAnswer(askId: "back", place: PhonePoint(lat: -43.9, lon: -173.4))])
  }

  @Test func turnedOffItCountsAtOnceAndTheMacHearsItLater() async throws {
    let (device, workspace) = try await allowed()
    device.whereabouts.isSlow = true
    await daemon.askPlace("open", for: .places)
    try await eventually("it looks") { device.whereabouts.looks == 1 }
    await daemon.turn {
      $0.unreachable = .hostSilent
      $0.cut()
    }
    try await eventually("no way to the Mac") { !workspace.link.isLive }
    await workspace.nearMe.turnOff()
    try await eventually("it stops looking") { device.whereabouts.stops == 1 }
    #expect(!workspace.nearMe.isOn)
    #expect(try device.identities.identity()?.nearMe == false)
    #expect(await daemon.ownerPlace.phones == ["dev_1"])

    await daemon.turn { $0.unreachable = nil }
    await workspace.retry()
    try await eventually("the Mac has heard it") { await daemon.ownerPlace.phones.isEmpty }
    #expect(await daemon.ownerPlace.answers.isEmpty)
  }

  @Test func takenBackOnAnotherDeviceItIsOffHereToo() async throws {
    let (device, workspace) = try await allowed()
    await daemon.turn { $0.ownerPlace.phones = [] }
    await workspace.nearMe.look()
    #expect(!workspace.nearMe.isOn)
    #expect(try device.identities.identity()?.nearMe == nil)
  }

  @Test func whatTheSystemRefusesIsNotAskedFor() async throws {
    let (device, workspace) = try await allowed()
    device.whereabouts.access = .refused
    await daemon.askPlace("one", for: .places)
    #expect(try await answers(1) == [PlaceAnswer(askId: "one")])
    #expect(device.whereabouts.looks == 0)
    #expect(await !workspace.nearMe.mayAsk())
    #expect(workspace.nearMe.access == .refused)
    // The system was asked once, before the signature.
    #expect(device.whereabouts.questions == 1)
    workspace.nearMe.openSettings()
    #expect(device.whereabouts.settings == 1)
  }
}
