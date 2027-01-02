import Foundation
import Testing
import XinuDemo
import XinuProtocol

@testable import XinuFeatures

/// Own taps at most three and then "Done", on the phone and on the Mac. What the system asks ("wants to use this page to
/// sign in") is counted apart.
@MainActor @Suite(.serialized) struct ConnectBudgetTests {
  private static let most = 4

  /// One service by each way there is, none with a set-up before it.
  private enum Way: String, CaseIterable, CustomTestStringConvertible {
    case google, microsoft, notes, lists, imap
    var testDescription: String { rawValue }
    /// The window of the system says whose page it will open.
    var systemPrompts: Int { self == .lists || self == .imap ? 0 : 1 }
  }

  /// Presses the main button of each page until the sheet is gone, and counts. The service in the list is the first.
  private func taps(_ flow: ConnectionFlow, for space: String) async -> Int {
    var taps = 1
    while !flow.isDone, taps < 20 {
      taps += 1
      switch flow.page {
      case .service, .work: await flow.connect(to: space)
      case .key:
        // A paste, or "Connect" under several values.
        let entries =
          flow.service?.entries ?? [ServiceEntry(name: "key", label: "Key", secret: true)]
        let wanted = entries.filter { $0.default == nil }.map { ($0.name, "good-key") }
        await flow.enter(Dictionary(uniqueKeysWithValues: wanted))
      case .connected: flow.close()
      default:
        Issue.record("\(flow.page) stands in the way")
        return taps
      }
    }
    return taps
  }

  private func isSetUp() async throws -> ConnectionsScene {
    let scene = try await ConnectionsScene()
    // Another account of the owner has brought the set-up already.
    scene.demo.connections.turn { state in
      for at in state.services.indices where state.services[at].setup == .once {
        state.services[at].setup = .done
      }
    }
    await scene.model.load()
    return scene
  }

  @Test(arguments: Way.allCases) private func connectingTakesThreeTapsAndDone(_ way: Way)
    async throws
  {
    let scene = try await isSetUp()
    let taps = await taps(scene.flow(.service(way.rawValue)), for: "personal")
    #expect(taps <= Self.most)
    #expect(scene.model.connected.map(\.service) == [way.rawValue])
    #expect(scene.demo.connections.turn { $0.pages } == way.systemPrompts)
  }

  /// The first account at work reads of its administrator, and no later one does.
  @Test func onlyTheFirstAccountAtWorkTakesOneMore() async throws {
    let scene = try await isSetUp()
    for most in [Self.most, Self.most - 1] {
      let taps = await taps(scene.flow(.service("microsoft")), for: "work")
      #expect(taps == most)
      await scene.model.load()
    }
  }

  /// Wherever more than three taps are needed, the sheet says so before the first of them.
  @Test func aSetupIsAnnouncedBeforeTheFirstTap() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { $0.services[0] = DemoConnections.google(.once) }
    await scene.model.load()
    var withSetup: [String] = []
    for service in scene.model.services where service.setup == .once {
      withSetup.append(service.id)
      let words = try #require(ConnectionWords.setup(service))
      let minutes = try #require(service.minutes)
      let place = try #require(service.place)
      let duration = minutes == 1 ? "1 minute" : "\(minutes) minutes"
      #expect(words.contains(duration))
      #expect(words.contains(place))
      #expect(ConnectionWords.before(service).joined(separator: " ").contains(duration))
    }
    #expect(withSetup == ["google", "microsoft", "telegram", "apple_notes"])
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
