import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// A device that the owner removes, and what it leaves at work (R-578).
@MainActor @Suite("removal.app") struct RemovalTests {
  private nonisolated static let old = "dev_old"
  private static let work = [
    DeviceWork(bot: "poppy", threadId: "thr_1", title: "Dinner for the club on Friday"),
    DeviceWork(bot: "ledger"),
  ]

  private func removal(
    _ work: [DeviceWork] = Self.work
  ) async throws -> (Demo, DeviceRemoval) {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.enrol(other: Self.old, name: "Old phone")
    await demo.daemon.set { $0.work[Self.old] = work }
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
    #expect(model.step == .isOver && model.problem == nil)
    #expect(await asked(demo) == ["revoke", "stop"], "the trust goes first")
    #expect(try await !isThere(demo))
    #expect(await demo.daemon.settings.work[Self.old] == nil)
  }

  @Test func whatItBeganGoesOnWhenTheOwnerLeavesIt() async throws {
    let (demo, model) = try await removal()
    model.say(.unused)
    await model.remove()
    #expect(model.step == .isOver)
    #expect(await asked(demo) == ["revoke"])
    #expect(await demo.daemon.settings.work[Self.old] == Self.work)
  }

  /// Whoever holds it may have begun something since the page was opened.
  @Test func aLostDeviceIsStoppedAlsoWhenNothingWasSeenOfIt() async throws {
    let (demo, model) = try await removal([])
    model.say(.lost)
    await model.remove()
    #expect(await asked(demo) == ["revoke", "stop"])
  }

  @Test func workThatCouldNotBeStoppedIsSaidAndCanBeStoppedAgain() async throws {
    let (demo, model) = try await removal()
    await demo.daemon.turn {
      $0.refusals["/devices/\(Self.old)/stop"] = ErrorBody(
        code: .toolFailed, message: "", retryable: false)
    }
    model.say(.lost)
    await model.remove()
    #expect(model.step == .leftWork && model.problem == StillAtWork.words)
    #expect(try await !isThere(demo), "it is out all the same")

    await demo.daemon.turn { $0.refusals = [:] }
    await model.remove()
    #expect(model.step == .isOver && model.problem == nil)
    #expect(await asked(demo) == ["revoke", "stop", "stop"])
  }

  @Test func aDeviceThatCouldNotBeRemovedIsStillThere() async throws {
    let (demo, model) = try await removal()
    await demo.daemon.turn {
      $0.refusals["/devices/\(Self.old)/revoke"] = ErrorBody(
        code: .toolFailed, message: "", retryable: false)
    }
    model.say(.lost)
    await model.remove()
    #expect(model.step == .asks && model.problem != nil)
    #expect(try await isThere(demo))
    #expect(await asked(demo) == ["revoke"], "nothing is stopped of one that is still there")
  }

  // MARK: Pictures

  @Test func thePageThatRemovesADevice() async throws {
    let (_, model) = try await removal()
    model.say(.lost)
    let faces = [
      "poppy": BotFace(slug: "poppy", name: "Poppy", shape: .egg, colour: .tomato),
      "ledger": BotFace(slug: "ledger", name: "Ledger", shape: .hex, colour: .leaf),
    ]
    let page = VStack(spacing: Space.card) {
      RemoveDeviceContent(model: model) { faces[$0] }
    }
    .font(Letters.message).multilineTextAlignment(.center).foregroundStyle(Tint.ink)
    let problems = LookPicture.check(page.padding(Space.l), "remove-device")
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
