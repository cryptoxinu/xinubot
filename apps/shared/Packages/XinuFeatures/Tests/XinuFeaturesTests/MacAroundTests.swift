import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What the app holds outside its main window, and what of it is left behind the lock.
@MainActor @Suite final class MacAroundTests {
  private let session = TestSession()

  private func around() async throws -> (around: MacAround, demo: Demo) {
    let demo = try await Demo(
      .scene("mac.work"), session: session, biometry: .touchID, pace: .milliseconds(1))
    await demo.client.start()
    let around = MacAround(
      client: demo.client, desk: Desk(),
      options: MacOptions(
        defaults: nil, login: LoginWay(state: { .off }, turn: { _ in }, showSettings: {})))
    around.turn(to: WindowSession(demo.client))
    try await eventually("the list is there") { around.needsCount > 0 }
    return (around, demo)
  }

  private func lock(_ around: MacAround) async throws {
    session.send(.locked)
    try await eventually("locked") {
      if case .open = WindowSession(around.client) { false } else { true }
    }
    around.turn(to: WindowSession(around.client))
  }

  @Test func behindTheLockThereIsANumberAndNoWord() async throws {
    let (around, demo) = try await around()
    let count = around.needsCount
    #expect(count == around.open?.roster.needsCount)
    try await lock(around)
    #expect(around.open == nil && around.desk.stage == nil && around.desk.roster == nil)
    #expect(around.needsCount == count)
    withExtendedLifetime(demo) {}
  }

  @Test func whatWasHandedOverWaitsForTheOwner() async throws {
    let (around, demo) = try await around()
    try await lock(around)
    session.set(opens: false)
    #expect(await !around.ask(with: .words("From a mail")))
    #expect(around.open == nil)
    session.set(opens: true)
    #expect(await around.ask())
    let quick = try #require(around.open?.quick)
    #expect(quick.composer?.text.contains("From a mail") == true)
    #expect(quick.space == nil && quick.answer == nil, "nothing is sent before Return")
    withExtendedLifetime(demo) {}
  }

  @Test func theEndOfThePairingForgetsEverything() async throws {
    let (around, demo) = try await around()
    try await lock(around)
    session.set(opens: false)
    _ = await around.ask(with: .words("From a mail"))
    await demo.client.wipe(revoked: true)
    around.turn(to: WindowSession(demo.client))
    #expect(around.isUnpaired && around.needsCount == 0 && around.open == nil)
    #expect(await !around.ask(with: .words("Another")))
  }

  /// The panel under the item offers a no, and where only a signature answers it offers nothing.
  @Test func thePanelNeverOffersAYes() async throws {
    let (around, demo) = try await around()
    let open = try #require(around.open)
    #expect(!open.roster.needs.isEmpty)
    for card in open.roster.needs {
      guard let action = open.notNow(for: card) else { continue }
      #expect(action.isUnsigned && action.putsAway && !action.ends, "\(card.kind)")
    }
    withExtendedLifetime(demo) {}
  }

  @Test func aTalkThatIsGoneHasNoWindow() async throws {
    let (around, demo) = try await around()
    let open = try #require(around.open)
    let talk = try #require(open.roster.threads.keys.first)
    #expect(open.isThere(.thread(talk)) && open.isThere(.inbox))
    #expect(!open.isThere(.thread("thr_gone")))
    withExtendedLifetime(demo) {}
  }
}
