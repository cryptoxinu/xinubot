import Foundation
import XinuCards
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// A page of a shop that waits for the owner, in a whole app with a daemon that answers as the real one does.
@MainActor
struct SiteScene {
  let demo: Demo
  let workspace: Workspace
  let stage: Stage
  let card: CardId
  let ask: SiteAsk
  nonisolated static let name = "sam@example.com"
  nonisolated static let word = "a-good-password"
  nonisolated static let code = "246810"

  init(_ change: @escaping @Sendable (inout FakeSite) -> Void = { _ in }) async throws {
    let (demo, workspace) = try await open(.scene("sites"))
    (self.demo, self.workspace) = (demo, workspace)
    stage = Stage(host: workspace, catalog: Catalog(registrations))
    let cards = await demo.daemon.cards
    guard
      let record = cards.last(where: {
        if case .signIn(let body) = $0.body { body.of == .site } else { false }
      }), case .signIn(let body) = record.body, let ask = SiteAsk(record.id, body)
    else { throw CancellationError() }
    (card, self.ask) = (record.id, ask)
    await demo.daemon.turn { [card] daemon in
      guard var site = daemon.sites.pages[card] else { return }
      change(&site)
      daemon.sites.pages[card] = site
    }
  }

  func flow(_ change: (inout SiteAsk) -> Void = { _ in }) -> SiteSignInFlow {
    var ask = ask
    change(&ask)
    return SiteSignInFlow(ask, workspace: workspace, stage: stage)
  }

  /// The sheet with its fields open.
  func opened() async -> SiteSignInFlow {
    let flow = flow()
    await flow.begin()
    return flow
  }

  /// The owner types and taps "Sign in".
  func submit(_ flow: SiteSignInFlow, _ word: String = Self.word) async {
    (flow.username, flow.password) = (Self.name, word)
    await flow.submit()
  }

  func sites() async -> FakeSites { await demo.daemon.sites }
  func asked(_ end: String) async -> [FakeDaemon.Seen] {
    await demo.daemon.seen.filter { $0.path.hasSuffix(end) && $0.method == "POST" }
  }
  /// The next tap on Face ID is a no.
  func closesFaceID() { demo.vault.state.withLock { $0.nextPrompt = .cancel } }
}

extension SiteSignInFlow {
  var said: Said? { if case .said(let said) = page { said } else { nil } }
}
