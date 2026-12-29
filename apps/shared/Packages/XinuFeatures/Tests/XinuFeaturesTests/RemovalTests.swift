import Foundation
import Look
import SwiftUI
import Testing
import XinuCompat
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A device that the owner removes, and what it leaves at work (R-578).
@MainActor @Suite("removal.app") struct RemovalTests {
  private nonisolated static let old = "dev_old"
  private nonisolated static let work = [
    DeviceWork(bot: "poppy", threadId: "thr_1", title: "Dinner for the club on Friday"),
    DeviceWork(bot: "ledger"),
  ]

  private func removal(
    _ work: [DeviceWork] = Self.work, onlyThere: Int? = nil
  ) async throws -> (Demo, DeviceRemoval) {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.enrol(other: Self.old, name: "Old phone")
    await demo.daemon.set {
      $0.work[Self.old] = work
      $0.onlyThere[Self.old] = onlyThere
    }
    let answer: DevicesAnswer = try await workspace.load("/devices")
    let device = try #require(answer.devices.first { $0.id == Self.old })
    let model = DeviceRemoval(device, workspace: workspace)
    await model.load()
    return (demo, model)
  }

  private func isThere(_ demo: Demo) async throws -> Bool {
    guard case .open(let workspace) = demo.client.phase else { return false }
    let answer: DevicesAnswer = try await workspace.load("/devices")
    return answer.devices.contains { $0.id == Self.old }
  }

  private func asked(_ demo: Demo) async -> [String] {
    await demo.daemon.seen.filter { $0.method == "POST" && $0.path.hasPrefix("/devices/") }
      .map { String($0.path.split(separator: "/").last ?? "") }
  }

  @Test func aLostDeviceTakesItsWorkWithItUnlessTheOwnerSaysOtherwise() async throws {
    let (demo, model) = try await removal()
    #expect(model.work == Self.work)
    #expect(!model.canRemove && !model.stopsWork, "nothing is chosen for the owner")
    await model.remove()
    #expect(await asked(demo).isEmpty)

    model.say(.lost)
    #expect(model.canRemove && model.stopsWork)
    model.say(.unused)
    #expect(model.canRemove && !model.stopsWork)
    model.say(.lost)
    await model.remove()
    #expect(model.isOver && model.problem == nil)
    #expect(await asked(demo) == ["revoke"], "one request takes both")
    #expect(try await !isThere(demo))
    #expect(await demo.daemon.settings.work[Self.old] == nil)
    #expect(await demo.daemon.settings.lost == [Self.old], "what was done on it teaches no bot")
  }

  /// The words beside the tick say what the button does with it, and never the opposite.
  @Test func theWordsFollowTheTick() async throws {
    let (_, model) = try await removal()
    #expect(model.fate?.hasPrefix("Say first why it goes.") == true)
    model.say(.lost)
    #expect(model.stopsWork && model.fate == nil, "the tick says it")
    model.toggleWork()
    #expect(!model.stopsWork && model.fate?.hasPrefix("These go on, but ask you first.") == true)
    let (_, unseen) = try await removal([])
    unseen.say(.lost)
    #expect(unseen.stopsWork && unseen.fate == nil)
  }

  /// Before it goes the owner reads what nobody could see after that (R-691).
  @Test func whatOnlyItCouldSeeIsCountedBeforeItGoes() async throws {
    #expect(try await removal().1.onlyThere == 0)
    let (_, model) = try await removal(onlyThere: 2)
    #expect(model.onlyThere == 2)
    #expect(VaultWords.onlyThere(2) == "2 things in your vault can be seen only on that device")
    let said = OpenersView.removal(opens: true, onlyThere: 1)
    #expect(said.hasPrefix(OpenersView.removal(opens: true)))
    #expect(said.contains("One thing in your vault can be seen only on that device. Once"))
    #expect(OpenersView.removal(opens: false, onlyThere: 0) == OpenersView.removal(opens: false))
  }

  /// Not known is said as that, and the device may go all the same.
  @Test func aCountThatDoesNotLoadIsSaidAndHoldsNothingUp() async throws {
    let (demo, model) = try await removal()
    #expect(!model.isNotCounted)
    let unread = DeviceRemoval(model.device, workspace: try workspace(of: demo))
    await demo.daemon.turn {
      $0.refusals["/devices/\(Self.old)/work"] = ErrorBody(
        code: .toolFailed, message: "", retryable: false)
    }
    #expect(!unread.isNotCounted, "nobody has asked yet")
    await unread.load()
    #expect(unread.isNotCounted && unread.onlyThere == nil)
    unread.say(.lost)
    #expect(unread.canRemove)

    await demo.daemon.turn { $0.refusals = [:] }
    await demo.daemon.set { $0.onlyThere[Self.old] = 2 }
    await unread.load()
    #expect(!unread.isNotCounted && unread.onlyThere == 2)

    let said = OpenersView.removal(opens: true, onlyThere: nil)
    #expect(said.contains("It is not known now whether something in your vault"))
    #expect(Unpair.message(onlyHere: nil).hasPrefix("It is not known now"))
  }

  private func workspace(of demo: Demo) throws -> Workspace {
    guard case .open(let workspace) = demo.client.phase else { throw NotOpen() }
    return workspace
  }
  private struct NotOpen: Error {}

  /// The same before this device itself is unpaired: nothing else could say it afterwards.
  @Test func whatOnlyThisOneSeesIsSaidBeforeItIsUnpaired() {
    let always = Unpair.message(onlyHere: 0)
    #expect(always.hasPrefix("What you have not sent yet is lost.") && !always.contains("vault"))
    let said = Unpair.message(onlyHere: 2)
    #expect(
      said.hasPrefix("2 things in your vault can be seen only on this \(Compat.deviceWord). Once"))
    #expect(said.hasSuffix(always))
  }

  @Test func whatItBeganGoesOnWhenTheOwnerLeavesIt() async throws {
    let (demo, model) = try await removal()
    model.say(.unused)
    await model.remove()
    #expect(model.isOver)
    #expect(await asked(demo) == ["revoke"])
    #expect(await demo.daemon.settings.work[Self.old] == Self.work)
    #expect(await demo.daemon.settings.lost.isEmpty, "what was done on it still counts")
  }

  /// Whoever holds it may have begun something since the page was opened, so the choice is there without a list too.
  @Test func aLostDeviceIsStoppedAlsoWhenNothingWasSeenOfIt() async throws {
    let (demo, model) = try await removal([])
    #expect(model.work == [] && !model.asksOfWork, "first why it goes")
    model.say(.lost)
    #expect(model.asksOfWork && model.stopsWork)
    await demo.daemon.set { $0.work[Self.old] = Self.work }
    await model.remove()
    #expect(model.isOver)
    #expect(await demo.daemon.settings.work[Self.old] == nil)
  }

  /// The app may end, or the connection, as soon as the trust is gone.
  @Test func theWorkStopsAlsoWhenNothingElseComesThrough() async throws {
    let (demo, model) = try await removal()
    await demo.daemon.turn {
      $0.refusals["/devices/\(Self.old)/stop"] = ErrorBody(
        code: .toolFailed, message: "", retryable: false)
    }
    model.say(.lost)
    await model.remove()
    #expect(try await !isThere(demo))
    #expect(await demo.daemon.settings.work[Self.old] == nil)
    #expect(model.isOver && model.problem == nil)
  }

  @Test func whatWasTappedStaysAsItIsUntilTheMacHasAnswered() async throws {
    let (demo, model) = try await removal()
    model.say(.lost)
    await demo.daemon.turn { $0.holds = "/devices/\(Self.old)/revoke" }
    async let removed: Void = model.remove()
    try await eventually("on its way") { await asked(demo) == ["revoke"] }
    #expect(model.isBusy)
    model.toggleWork()
    model.say(.unused)
    #expect(model.why == .lost && model.stopsWork, "the page shows what is being done")
    await demo.daemon.letGo()
    await removed
    #expect(model.isOver)
    #expect(await demo.daemon.settings.work[Self.old] == nil)
  }

  @Test func aDeviceThatCouldNotBeRemovedIsStillThere() async throws {
    let (demo, model) = try await removal()
    await demo.daemon.turn {
      $0.refusals["/devices/\(Self.old)/revoke"] = ErrorBody(
        code: .toolFailed, message: "", retryable: false)
    }
    model.say(.lost)
    await model.remove()
    #expect(!model.isOver && model.problem != nil)
    #expect(try await isThere(demo))
    #expect(await demo.daemon.settings.work[Self.old] == Self.work, "nothing of it is stopped")
  }

  // MARK: The list

  @Test func devicesThatCouldNotBeReadAreNotNone() async throws {
    let (demo, workspace) = try await open(.empty)
    let answer = Reading<DevicesAnswer>()
    #expect(OtherDevices.trouble(answer, link: .live) == nil, "it is being read")
    #expect(OtherDevices.trouble(answer, link: .connecting) == nil)
    #expect(OtherDevices.trouble(answer, link: .unreachable) != nil)

    await demo.daemon.turn {
      $0.refusals["/devices"] = ErrorBody(code: .toolFailed, message: "", retryable: false)
    }
    await answer.read("/devices", of: workspace)
    #expect(answer.value == nil)
    #expect(OtherDevices.trouble(answer, link: .live)?.contains("could not be read") == true)

    await demo.daemon.turn { $0.refusals = [:] }
    await answer.read("/devices", of: workspace)
    #expect(answer.value != nil && OtherDevices.trouble(answer, link: .live) == nil)
    #expect(OtherDevices.trouble(answer, link: .unreachable) == nil, "what was read stays")
  }

  // MARK: Pictures

  @Test(arguments: [false, true]) func thePageThatRemovesADevice(isIdle: Bool) async throws {
    let (_, model) = try await removal(isIdle ? [] : Self.work)
    model.say(.lost)
    let faces = [
      "poppy": BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
      "ledger": BotFace(slug: "ledger", name: "Ledger", shape: .hex, colour: .leaf),
    ]
    let page = VStack(spacing: Space.card) {
      RemoveDeviceContent(model: model) { faces[$0] }
    }
    .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
    let problems = LookPicture.check(
      page.padding(Space.l), isIdle ? "remove-device-idle" : "remove-device")
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func thePageThatCountsWhatOnlyItCouldSee(size: DynamicTypeSize)
    async throws
  {
    let (_, model) = try await removal([], onlyThere: 2)
    model.say(.lost)
    let page = VStack(spacing: Space.card) {
      RemoveDeviceContent(model: model) { _ in nil }
    }
    .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
    let problems = LookPicture.check(
      page.padding(Space.l), "remove-device-vault-\(size == .large ? "usual" : "largest")",
      size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func thePageThatCouldNotCount(size: DynamicTypeSize) async throws {
    let (demo, model) = try await removal([])
    let unread = DeviceRemoval(model.device, workspace: try workspace(of: demo))
    await demo.daemon.set { $0.countsVault = false }
    await unread.load()
    unread.say(.lost)
    let page = VStack(spacing: Space.card) {
      RemoveDeviceContent(model: unread) { _ in nil }
    }
    .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
    let problems = LookPicture.check(
      page.padding(Space.l), "remove-device-unknown-\(size == .large ? "usual" : "largest")",
      size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
