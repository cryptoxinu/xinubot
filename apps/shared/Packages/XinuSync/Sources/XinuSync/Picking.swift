import Foundation
import XinuProtocol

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
