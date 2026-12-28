#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// An invented workspace with conversations of every kind, for the page on which the owner says what bots may do there.
  extension DemoConnections {
    static let chatKey = "slack:"
    public static let chat: AccountId = "acc_chat"

    public static func conversation(
      _ id: String, _ title: String, _ kind: String = "public",
      _ access: ConnectionChoice.Access = .read, shared: Bool = false
    ) -> ConnectionChoice {
      ConnectionChoice(
        id: id, title: title, kind: kind, access: access,
        setting: "\(chatKey)\(chat):conversation:\(id)", external: shared)
    }

    static func withChat(_ state: inout State) {
      state.rows.append(
        connected(chat, "Sam at Northwind", space: "work", service: "slack") {
          $0.hasConversations = true
          $0.can = ConnectionCan(
            reads: ["your Slack conversations"], asks: ["posts a message", "reacts to one"])
          $0.own = ServiceView(
            id: "slack", name: "Slack", aliases: [], group: "chat", route: "built_in",
            setup: .done, available: true, signIn: .oauth, redirect: .loopback, can: $0.can)
        })
      state.conversations[chat] = [
        conversation("C1", "#general"), conversation("C2", "#design-review", "public", .write),
        conversation("C3", "#salaries-and-reviews-of-the-whole-company", "private", .none),
        conversation("C4", "#northwind-and-harbour", shared: true),
        conversation("C5", "#launch", "private"), conversation("D1", "Mara Lindqvist", "dm"),
        conversation("D2", "Theo Brandt", "dm"), conversation("G1", "Mara, Theo, Ines", "group_dm"),
        conversation("C6", "#random"),
      ]
    }

    /// The owner has signed what bots may do in one conversation.
    static func settle(_ state: inout State, _ item: PolicyNow.Item) -> AccountId? {
      for (account, all) in state.conversations {
        guard let index = all.firstIndex(where: { $0.setting == item.key }) else { continue }
        let access: ConnectionChoice.Access =
          if case .string(let word) = item.value { .init(rawValue: word) } else { .read }
        state.conversations[account]?[index].access = access
        return account
      }
      return nil
    }
  }
#endif
