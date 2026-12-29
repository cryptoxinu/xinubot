import Foundation
import XinuProtocol

/// What the page "Connections" asks of the daemon. Nothing here is queued: a tap that nobody answered did nothing.
extension Workspace {
  /// Every connection as it is now, and every service that can be connected.
  public func connections() async throws -> AccountsAnswer {
    try await accounts("/accounts")
  }

  /// The same with what can be chosen of one account, such as its conversations. The service itself is asked for them.
  /// `conversation`: its id there, or a part of its name.
  public func connections(choicesOf id: AccountId, conversation: String? = nil) async throws
    -> AccountsAnswer
  {
    var path = "/accounts?choices=\(id)"
    if let conversation {
      // Only letters and digits stay as they are, so no name ends the word or adds another one.
      guard let word = conversation.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
      else { throw DaemonError.unreadable }
      path += "&conversation=\(word)"
    }
    return try await accounts(path)
  }

  private func accounts(_ path: String) async throws -> AccountsAnswer {
    let data = try await engine.read(path)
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
