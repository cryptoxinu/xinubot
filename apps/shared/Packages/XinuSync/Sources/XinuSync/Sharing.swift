import Foundation
import XinuProtocol
import XinuStore

/// What the owner shared from another app and sends from this one now.
extension Workspace {
  /// Whether the message with this `clientOpId` was given to the outbox or has arrived. The app can end between that and
  /// the moment when it lets go of what was shared.
  public func knows(message id: UUID) async throws -> Bool { try await store.knows(op: id) }

  /// Sends into the newest talk of the bot in this space, or into a new one, which only the Mac can begin. Nil: the Mac
  /// was not reached for that, and nothing was sent or kept.
  public func share(
    _ blocks: [MessageBlock], with bot: Slug, in space: Slug, id: UUID,
    within limit: Duration = askReach, pin: PinPresenter? = nil
  ) async throws -> ThreadId? {
    guard let bot = try await activeBots().first(where: { $0.slug == bot }),
      let thread = try await talk(with: bot, in: space, within: limit, while: { true })
    else { return nil }
    // It was shared earlier, perhaps while the app was closed. The owner sends it now, from the open app.
    try await ready(for: blocks, pin: pin)
    try await send(blocks, in: thread, id: id, way: .share)
    return thread
  }
}
