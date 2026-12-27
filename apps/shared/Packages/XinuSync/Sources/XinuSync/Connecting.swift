import Foundation
import XinuProtocol

/// What the page "Connections" asks of the daemon. Nothing here is queued: a tap that nobody answered did nothing.
extension Workspace {
  /// Every connection as it is now, and every service that can be connected. With `account` also what there is to choose
  /// from in that one, as its calendars or its chats.
  public func connections(choicesOf account: AccountId? = nil) async throws -> AccountsAnswer {
    let data = try await engine.read("/accounts" + (account.map { "?choices=\($0)" } ?? ""))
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
}
