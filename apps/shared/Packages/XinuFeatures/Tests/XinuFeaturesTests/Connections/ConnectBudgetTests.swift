import Foundation
import Testing
import XinuDemo
import XinuProtocol

@testable import XinuFeatures

/// Own taps at most three and at most a minute outside of the page of the service, on the phone and on the Mac. What
/// the system asks ("wants to use this page to sign in") is counted apart.
@MainActor @Suite(.serialized) struct ConnectBudgetTests {
  private static let most = 3
  private static let longest = Duration.seconds(60)

  /// One service by each way there is, none with a set-up before it.
  private enum Way: String, CaseIterable, CustomTestStringConvertible {
    case google, microsoft, notes, lists, imap
    var testDescription: String { rawValue }
    /// The window of the system says whose page it will open.
    var systemPrompts: Int { self == .lists || self == .imap ? 0 : 1 }
  }

  @Test(arguments: Way.allCases) private func connectingTakesThreeTaps(_ way: Way) async throws {
    let scene = try await ConnectionsScene()
    // Another account of the owner has brought the set-up already.
    scene.demo.connections.turn { state in
      for at in state.services.indices where state.services[at].setup == .once {
        state.services[at].setup = .done
      }
    }
    await scene.model.load()
    var taps = 0
    let began = ContinuousClock.now
    taps += 1  // The service in the list.
    let flow = scene.flow(.service(way.rawValue))
    taps += 1  // "Connect to Personal".
    await flow.connect(to: "personal")
    if flow.page == .key {
      taps += 1  // A paste, or "Connect" under several values.
      let entries =
        flow.service?.entries ?? [
          ServiceEntry(name: "key", label: "Key", secret: true)
        ]
      await flow.enter(
        Dictionary(
          uniqueKeysWithValues: entries.filter { $0.default == nil }.map { ($0.name, "good-key") }))
    }
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    #expect(taps <= Self.most)
    #expect(ContinuousClock.now - began < Self.longest)
    #expect(scene.demo.connections.turn { $0.pages } == way.systemPrompts)
  }

  /// Wherever more than three taps are needed, the sheet says so before the first of them.
  @Test func aSetupIsAnnouncedBeforeTheFirstTap() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { $0.services[0] = DemoConnections.google(.once) }
    await scene.model.load()
    var withSetup = 0
    for service in scene.model.groups.flatMap(\.services) where service.setup == .once {
      withSetup += 1
      let words = try #require(ConnectionWords.setup(service))
      #expect(words.contains("\(service.minutes ?? 0) minutes"))
      #expect(words.contains(service.place ?? "-"))
    }
    #expect(withSetup == 2)
  }

  /// From the card: one tap, and the page of the service.
  @Test func aRepairTakesOneTap() async throws {
    for service in ["google", "notes"] {
      let scene = try await ConnectionsScene([
        DemoConnections.connected("acc_1", "sam@example.com", service: service) {
          ($0.words, $0.reason, $0.next) = (.needsYou, "revoked", .signIn)
        }
      ])
      let flow = scene.flow(.detail, id: "acc_1")
      await flow.repair()
      #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    }
  }
}
