#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// Accounts at invented sites, at which the owner signs in on a page of the bot's browser.
  extension DemoConnections {
    /// The way to any site. The Mac names it only once sites are switched on, and so does no scene but that of the sites.
    public static let site = ServiceView(
      id: "site.address", name: "A site you sign in to", aliases: ["website", "site", "login"],
      group: "other", route: "browser", setup: .none, available: true, signIn: .liveView,
      can: siteCan)
    private static let siteCan = ConnectionCan(
      reads: ["what you see there when you are signed in"],
      asks: ["sends, orders or changes something"])

    /// An account of a site, as `connections/sites.ts` of the daemon has it.
    public static func account(
      _ id: AccountId, _ host: String, label: String? = nil, space: Slug = "personal",
      change: (inout ConnectionView) -> Void = { _ in }
    ) -> ConnectionView {
      var row = ConnectionView(
        id: id, service: site.id, space: space, label: label ?? host, rev: 1, words: .working,
        paused: false, deadlines: [], bots: ["poppy"], can: siteCan)
      let key = "browser.account.\(id)"
      (row.settings, row.botsKey) = (key, key)
      row.own = ServiceView(
        id: site.id, name: host, aliases: [], group: "other", route: "browser", setup: .none,
        available: true, signIn: .liveView, can: siteCan)
      row.stays = "To end it at \(host) too, sign out there, or change the password."
      change(&row)
      return row
    }

    public static let shop: AccountId = "acc_01JZ00000000000000000SH0P1"
    public static let second: AccountId = "acc_01JZ00000000000000000SH0P2"
    public static let club: AccountId = "acc_01JZ00000000000000000C1VB1"

    public static let sites = [
      account(shop, "shop.example", label: "sam@example.com"),
      account(second, "shop.example", label: "alex@example.com"),
      account(club, "club.example") {
        ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .liveView)
      },
    ]

    static func addSite(
      _ state: inout State, _ body: JSONObject, _ text: (String) -> String?
    ) throws -> (any Encodable, AccountId?) {
      guard case .object(let given)? = body["definition"],
        case .string(let address)? = given["address"], let url = URL(string: address),
        url.scheme == "https", let host = url.host()
      else {
        throw Refusal(
          .invalidArgument, "a site is given by its address, which begins with https://")
      }
      if host.hasSuffix(".local") {
        throw Refusal(.invalidArgument, "this address is inside a private network")
      }
      let made = account(
        "acc_01JZ0000000000000000NEW00\(state.next() % 10)", host, label: text("label"),
        space: text("space") ?? "personal"
      ) { ($0.words, $0.next, $0.bots) = (.notFinished, .liveView, []) }
      state.rows.append(made)
      return (AccountAnswer(accounts: [made]), made.id)
    }

    /// Bots that may use an account no more need no signature.
    static func fewer(_ state: inout State, _ rules: [DemoRule]) -> (any Encodable, AccountId?)? {
      guard let item = rules.first?.item, rules.count == 1, let (id, bots) = bots(item),
        let row = state.rows.first(where: { $0.id == id }),
        Set(bots).isSubset(of: row.bots)
      else { return nil }
      _ = letIn(&state, item)
      return (
        PolicyPendingAnswer(
          pendingId: "", diff: "", diffDigest: "", policyVersion: 3, inForce: true), id
      )
    }

    /// The bots that may use this account from now on.
    static func letIn(_ state: inout State, _ item: PolicyNow.Item) -> AccountId? {
      guard let (id, bots) = bots(item), let at = state.rows.firstIndex(where: { $0.id == id })
      else { return nil }
      state.rows[at].bots = bots
      state.rows[at].rev += 1
      return id
    }

    private static func bots(_ item: PolicyNow.Item) -> (AccountId, [Slug])? {
      let start = "browser.account."
      guard item.key.hasPrefix(start), case .array(let all) = item.value else { return nil }
      let bots = all.compactMap { if case .string(let bot) = $0 { bot } else { nil } }
      return (String(item.key.dropFirst(start.count)), bots)
    }

    /// The browser says that somebody is signed in there now.
    func signedIn(at account: AccountId) {
      turn { state in
        guard let at = state.rows.firstIndex(where: { $0.id == account }) else { return }
        (state.rows[at].words, state.rows[at].reason) = (.working, nil)
        state.rows[at].next = nil
        state.rows[at].rev += 1
      }
      Task { await say(account) }
    }
  }
#endif
