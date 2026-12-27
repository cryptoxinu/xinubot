import Foundation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

enum SecondOpinion {
  static let route = "POST /messages/{id}/second-opinion"

  /// The daemon checks the owner, model and budget again. Only it knows who can be asked.
  static func available(
    in content: ThreadContent, for message: MessageRecord, on device: DeviceId
  ) -> Bool {
    guard message.role == .bot, let run = message.runId,
      let thread = content.thread, thread.id == message.threadId,
      thread.privateTo == nil || thread.privateTo == device
    else { return false }
    if let current = content.run, current.id == run, current.state != .succeeded { return false }
    return !content.cards.contains { $0.state == .open && $0.isSecondOpinion }
  }

  /// The returned card can also explain why nobody was asked. Never send the words of the answer.
  @MainActor static func ask(
    _ message: MessageRecord, on host: any StageHost
  ) async throws -> SecondOpinionAsked {
    guard host.link == .live else { throw TransportError.hostSilent }
    let result = try await host.now(
      Mutation(
        kind: .other, route: "POST /messages/\(message.id)/second-opinion",
        threadId: message.threadId))
    return try JSONDecoder().decode(SecondOpinionAsked.self, from: JSONEncoder().encode(result))
  }
}
