import Foundation
import Testing
import XinuProtocol

@testable import XinuSync

/// "Unpair" on the device itself. The Mac hears it first, and says whose the others are before the last one goes.
@MainActor @Suite struct UnpairTests {
  let daemon = FakeDaemon()

  private func revokes() async -> [RevokeRequest] {
    await daemon.seen.filter { $0.path == "/devices/dev_1/revoke" }.compactMap {
      try? JSONDecoder().decode(RevokeRequest.self, from: $0.body)
    }
  }

  private func isUnpaired(_ client: Client) -> Bool {
    if case .unpaired = client.phase { true } else { false }
  }

  @Test func theMacHearsItAndNoOtherWordOfIt() async throws {
    let device = try await Device(daemon, id: "dev_1")
    _ = try await device.open()
    #expect(await device.client.leave().isEmpty)
    #expect(await revokes().count == 1)
    #expect(await daemon.devices["dev_1"] == nil)
    // The Mac says on the stream that this device is gone. The owner did it, so the first page does not tell it.
    try await eventually("unpaired") { isUnpaired(device.client) }
    #expect(!device.client.wasRevoked)
  }

  @Test(arguments: [WhoseDevice.Is.mine, .notMe, .later])
  func theLastOneSaysWhoseTheOthersAre(_ answer: WhoseDevice.Is) async throws {
    let device = try await Device(daemon, id: "dev_1")
    _ = try await device.open()
    await daemon.enrol(other: "dev_new", name: "Kitchen iPhone")
    await daemon.set { $0.inQuestion = ["dev_new"] }
    let open = await device.client.leave()
    #expect(open.map(\.id) == ["dev_new"] && open.map(\.name) == ["Kitchen iPhone"])
    guard case .open = device.client.phase else {
      Issue.record("it went before the owner said anything")
      return
    }
    #expect(await daemon.devices["dev_1"] != nil)

    let said = [WhoseDevice(deviceId: "dev_new", is: answer)]
    #expect(await device.client.leave(about: said).isEmpty)
    let sent = await revokes()
    #expect(sent.map(\.about) == [nil, said])
    #expect(Set(sent.map(\.clientOpId)).count == 2)
    #expect(await daemon.devices["dev_1"] == nil)
    #expect(await (daemon.devices["dev_new"] == nil) == (answer == .notMe))
    try await eventually("unpaired") { isUnpaired(device.client) }
    #expect(!device.client.wasRevoked)
  }

  /// A line breaks off and is there again a moment later. That is no reason to go without a word.
  @Test func itAsksAlsoWhileTheConnectionComesBack() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.enrol(other: "dev_new", name: "Kitchen iPhone")
    await daemon.set { $0.inQuestion = ["dev_new"] }
    await daemon.turn { $0.holds = "/hello" }
    await daemon.cut()
    try await eventually("it connects anew") { workspace.link == .connecting }
    let leaving = Task { await device.client.leave() }
    await daemon.letGo()
    #expect(await leaving.value.map(\.id) == ["dev_new"])
    #expect(!isUnpaired(device.client))
    #expect(await daemon.devices["dev_1"] != nil)
  }

  /// Before it goes the owner hears how many things in the vault nobody could see after that (R-691).
  @Test func itCountsWhatOnlyItCanSeeBeforeItGoes() async throws {
    let device = try await Device(daemon, id: "dev_1", clock: ContinuousClock())
    #expect(await device.client.seenOnlyHere() == nil, "it is not open yet")
    _ = try await device.open()
    #expect(await device.client.seenOnlyHere() == 0)
    await daemon.set { $0.onlyThere = ["dev_1": 2, "dev_2": 5] }
    #expect(await device.client.seenOnlyHere() == 2)
    #expect(await revokes().isEmpty)
    await daemon.set { $0.countsVault = false }
    #expect(await device.client.seenOnlyHere() == nil, "not told is not none")
  }

  /// A device that is lost goes at once, also when the Mac takes its time to count.
  @Test func aCountThatDoesNotComeHoldsNothingUp() async throws {
    let device = try await Device(daemon, id: "dev_1")
    _ = try await device.open()
    await daemon.turn { $0.holds = "/devices/dev_1/work" }
    #expect(await device.client.seenOnlyHere() == nil)
    await daemon.letGo()
  }

  /// The phone may be about to be given away.
  @Test func itGoesAlsoWhenTheMacCannotBeReached() async throws {
    let device = try await Device(daemon, id: "dev_1")
    let workspace = try await device.open()
    await daemon.turn { $0.unreachable = .hostSilent }
    await daemon.cut()
    try await eventually("cut") { !workspace.link.isLive }
    #expect(await device.client.leave().isEmpty)
    #expect(isUnpaired(device.client) && !device.client.wasRevoked)
    #expect(await revokes().isEmpty)
  }
}
