#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSync

  /// A bot of the owner's own at Telegram, with the steps and words of the daemon.
  extension DemoConnections {
    /// What the owner has done there, as the service tells the Mac of it.
    public enum Telegram: Sendable { case nothing, started, connected }

    static let telegram = ServiceView(
      id: "telegram", name: "Telegram", aliases: [], group: "chat", route: "built_in",
      setup: .once, minutes: 5, place: "BotFather in Telegram", available: true,
      note:
        "Needs setup once, about 5 minutes. Xinu Bot will see new messages in the private chats you choose in Telegram, from now on. It cannot see older messages or groups. It keeps their text for 90 days so it can search them. If Xinu Bot is off or paused for over a day, a message you delete in that time stays until then. What a task needs goes to this space's model providers, never to one that trains on it or may. It asks you before every message it sends.",
      signIn: .key,
      can: ConnectionCan(
        reads: ["the Telegram chats you choose"], asks: ["sends a message there"]),
      entries: [ServiceEntry(name: "token", label: "The bot's token", secret: true)],
      guide: ServiceGuide(
        id: "telegram_bot", name: "A Telegram bot of your own", ownedBy: .personalAccount,
        steps: [
          GuideStep(
            say: "Open BotFather in Telegram and make a new bot.", kind: .open, url: botFather),
          GuideStep(
            say: "Turn on Secretary Mode for the bot.", kind: .copy, text: "/mybots"),
          GuideStep(
            say: "Turn off joining groups for the bot.", kind: .copy, text: "/setjoingroups"),
          GuideStep(
            say: "Paste the bot's token.", kind: .enter, entry: "token", secret: true),
          GuideStep(say: "Checking the bot.", kind: .check, url: botFather),
          GuideStep(say: allows, kind: .sign),
          GuideStep(
            say:
              "Open your bot from your own Telegram and press Start. The link works once.",
            kind: .open),
          GuideStep(
            say:
              "In Telegram open Settings, Chat Automation. Add your bot, choose the chats, and allow only replying.",
            kind: .check),
        ]))
    private static let botFather = "https://t.me/BotFather"
    private static let allows =
      "Xinu Bot may read the chats you choose, keep their text for 90 days, send what a task needs to this space's model providers, and take the bot out of any group someone adds it to."

    private static let allowsFor =
      "This is for the Telegram connection “Telegram” in Personal."

    /// The steps from the token on, which the daemon looks at itself.
    static func lookAtBot(_ state: inout State, _ row: ConnectionView) -> any Encodable {
      guard let at = row.step else { return Ready() }
      let token = state.entered[row.id]?["token"]
      let key = "telegram.\(row.id).setup"
      var (n, said) = (at.n, Step(step: at))
      switch at.n {
      case ..<4: n += 1
      case 4 where token == nil: said.missing = "Nothing was pasted yet."
      case 4, 5:
        if token == state.key || state.telegramGoesOn {
          n = 6
          let asked = ask(&state, [DemoRule(key, .integer(1), [allows, allowsFor])])
          change(&state, row.id) { ($0.pendingId, $0.next) = (asked.pendingId, .signature) }
        } else {
          n = 4
          said.missing =
            "Telegram does not know this token. Copy it once more from BotFather and paste it."
        }
      case 6: if state.rules.items.contains(where: { $0.key == key }) { n = 7 }
      default:
        if state.telegramGoesOn { state.telegram = at.n == 7 ? .started : .connected }
        switch state.telegram {
        case .nothing: (n, said.missing) = (7, "Nobody has pressed Start yet.")
        case .started: (n, said.found) = (8, "That was Sam Rivera.")
        case .connected: n = 9
        }
      }
      // The link is new to the owner when they come to it, and nothing is missing then.
      if n == 7, at.n < 7 { said.missing = nil }
      if n == 7 { said.url = "https://t.me/sams_helper_bot?start=a-link" }
      guard n <= at.of else {
        (state.account, state.item) = ("Sam Rivera", "Messages from now on are read.")
        state.entered[row.id] = ["token": state.key]
        change(&state, row.id) { ($0.step, $0.next) = (nil, .key) }
        return Ready()
      }
      let step = ConnectionStep(guide: at.guide, n: n, of: at.of)
      said.step = step
      let isAsked = n == 6
      if n != at.n {
        change(&state, row.id) { ($0.step, $0.next) = (step, isAsked ? .signature : .guide) }
      }
      return said
    }

    /// One that works, with the chats that are kept.
    static func withTelegram(_ state: inout State, now: Date) {
      state.rows = [
        connected(
          "acc_telegram", "Sam Rivera", service: telegram.id, seen: now.addingTimeInterval(-60))
      ]
      let names = [
        "Lee Moss", "Kim Reed", "Book club", "Nora", "Idris Vale", "Aunt May", "The plumber",
      ]
      state.conversations["acc_telegram"] = names.enumerated().map {
        ConnectionChoice(id: "tgc:\($0.offset)", title: $0.element, kind: "chat")
      }
    }
  }
#endif
