import Foundation
import XinuProtocol

/// What the page "Connections" asks of the daemon. Nothing here is queued: a tap that nobody answered did nothing.
extension Workspace {
  /// Every connection as it is now, and every service that can be connected.
  public func connections() async throws -> AccountsAnswer {
    let data = try await engine.read("/accounts")
    guard let answer = try? JSONDecoder().decode(AccountsAnswer.self, from: data) else {
      throw DaemonError.unreadable
    }
    return answer
  }

  public func connectionChanges() async -> AsyncStream<Void> { await engine.connectionChanges() }

  /// What the owner calls each bot.
  public func botNames() async -> [Slug: String] {
    for await roster in store.observeRoster() {
      return Dictionary(roster.bots.map { ($0.slug, $0.name) }) { $1 }
    }
    return [:]
  }

  /// The same for those that work in one space.
  public func botNames(in space: Slug) async -> [Slug: String] {
    for await roster in store.observeRoster() {
      let there = roster.bots.filter { $0.spaces.contains(space) && $0.state == .active }
      return Dictionary(there.map { ($0.slug, $0.name) }) { $1 }
    }
    return [:]
  }
}
