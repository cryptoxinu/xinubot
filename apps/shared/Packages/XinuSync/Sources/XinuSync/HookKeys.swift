import Foundation
import XinuProtocol
import XinuStore

/// The keys with which other programs start work (R-351). The Mac makes each one and tells it once, so nothing here
/// keeps it: it is in no store, no log and no error on this device.
extension Workspace {
  /// A key for each hook that is switched on and takes no call yet, because it has none. A key that was made is told
  /// even when the one after it was not: `isWhole` says whether any is still missing.
  public func missingHookKeys(for signed: [AutomationRef]? = nil) async -> (
    keys: [HookKey], isWhole: Bool
  ) {
    var keys: [HookKey] = []
    do {
      let answer: AutomationsAnswer = try await read("/automations")
      for automation in answer.automations where automation.enabled {
        if let signed,
          !signed.contains(where: {
            $0.bot == automation.bot && $0.slug == automation.slug
              && $0.version == (automation.approvedVersion ?? automation.version)
          })
        {
          continue
        }
        for hook in automation.hooks ?? [] where !hook.hasKey {
          keys.append(
            try await newHookKey(bot: automation.bot, slug: automation.slug, hook: hook.hook))
        }
      }
      return (keys, true)
    } catch { return (keys, false) }
  }

  /// Another key. The one before counts for nothing from then on.
  public func newHookKey(bot: Slug, slug: Slug, hook: Slug) async throws -> HookKey {
    let answer = try await now(
      Mutation(kind: .other, route: "POST /automations/\(bot)/\(slug)/hooks/\(hook)/key"))
    guard let key: HookKey = Lenient.decode(answer) else { throw DaemonError.unreadable }
    return key
  }
}
