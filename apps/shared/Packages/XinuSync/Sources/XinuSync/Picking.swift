import Foundation
import XinuProtocol
import XinuStore

/// Which agent a bot is to work with (R-736). Without `only` any can answer.
public struct AgentWish: Sendable, Equatable {
  public var only: AgentOnly?
  /// Others stand in while that one cannot answer. Without it nobody does.
  public var elsewhere: Bool
  /// Small work goes to a small model.
  public var efficient: Bool

  public init(only: AgentOnly? = nil, elsewhere: Bool = false, efficient: Bool = false) {
    (self.only, self.elsewhere, self.efficient) = (only, elsewhere, efficient)
  }
  public init(_ agent: BotAgent) {
    self.init(only: agent.only, elsewhere: agent.elsewhere, efficient: agent.efficient)
  }
}

/// What the picker of the models and the page of its sign-ins read. The app keeps none of it.
extension Workspace {
  /// Which models there are for a talk, a bot or everyone, and which of them answers now.
  public func modelPicker(_ query: ModelPickerQuery) async throws -> ModelPickerAnswer {
    var parts = URLComponents()
    parts.path = "/models/picker"
    parts.queryItems =
      [URLQueryItem(name: "scope", value: query.scope.rawValue)]
      + [("id", query.id), ("space", query.space)].compactMap { name, value in
        value.map { URLQueryItem(name: name, value: $0) }
      }
    return try await answer(parts.string ?? parts.path)
  }

  /// Keeps a bot to one agent, or lets it go, and says how sparing it is. Everything that the page shows is sent.
  public func keep(_ bot: Slug, to wish: AgentWish) async throws {
    try await now(
      Mutation(
        kind: .other, route: "POST /models/agent",
        body: [
          "bot": .string(bot), "only": try wish.only.map { try json($0) } ?? .null,
          "elsewhere": .bool(wish.elsewhere), "efficient": .bool(wish.efficient),
        ]))
  }

  /// The sign-ins at the companies of the models, and the ways to a new one.
  public func modelDoors() async throws -> ModelDoorsAnswer { try await answer("/models/doors") }

  /// Which work in the background may use a plan of the owner's (R-718).
  public func modelLeaves() async throws -> ModelLeavesAnswer { try await answer("/models/leaves") }

  private func answer<Answer: Decodable>(_ path: String) async throws -> Answer {
    let data = try await engine.read(path)
    guard let answer = try? JSONDecoder().decode(Answer.self, from: data) else {
      throw DaemonError.unreadable
    }
    return answer
  }
}
