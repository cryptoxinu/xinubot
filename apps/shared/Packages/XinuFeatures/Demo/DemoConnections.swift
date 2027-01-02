#if DEBUG
  import Foundation
  import Synchronization
  import XinuFeatures
  import XinuProtocol
  import XinuSync

  /// The routes of Connections, as the daemon answers them, with invented services and accounts. The page of a service
  /// is a function here, and the way back to the app is the real one.
  public final class DemoConnections: Sendable {
    /// What comes of a sign-in at the page of the service.
    public enum Outcome: Sendable {
      case granted
      /// The owner closes the window.
      case closed
      case refused(String)
      case choice(SignInAnswer.Why, shown: String, takenIn: Slug?)
      /// The owner unticked the last part of the suite.
      case withoutLastPart
    }

    public struct State: Sendable {
      public var services: [ServiceView] = DemoConnections.services
      public var rows: [ConnectionView] = []
      public var account = "sam@example.com"
      public var item = "Lunch on Friday"
      public var outcome = Outcome.granted
      /// A guard that lets no account in.
      public var guardReason: String?
      /// The key that a service takes.
      public var key = "good-key"
      /// Where a sign-in leads.
      public var signInPage = "https://signin.example.com/authorize"
      public var steps = 0
      /// What the owner has done in Telegram so far.
      public var telegram = Telegram.nothing
      /// The owner does there what each step asks for, before the Mac looks.
      public var telegramGoesOn = false
      /// What stands in the way in Notes on the Mac.
      public var missingOnMac: String?
      public internal(set) var entered: [AccountId: [String: String]] = [:]
      /// The rules in force and what waits for a signature.
      public var rules = PolicyNow(policyVersion: 3, items: [], pending: [])
      /// The conversations of an account, by its id. One that is not here has none.
      public var conversations: [AccountId: [ConnectionChoice]] = [:]
      /// What a connector asks to be signed once it is signed itself, by its key.
      public var toolsAfter: [String: [DemoRule]] = [:]
      public fileprivate(set) var pages = 0
      /// The same request again, after its answer got lost, is not carried out twice.
      fileprivate var answered: [String: Data] = [:]
      /// The sign-in that the service has not answered yet.
      public fileprivate(set) var open: (state: String, row: AccountId, asked: AccountId)?
      fileprivate var choice: (id: String, row: AccountId)?
      fileprivate var count = 0

      mutating func next() -> Int {
        count += 1
        return count
      }
    }

    private let state = Mutex(State())
    private let daemon: FakeDaemon

    public init(_ daemon: FakeDaemon, rows: [ConnectionView] = []) {
      self.daemon = daemon
      state.withLock { $0.rows = rows }
    }

    public func install(links: TestLinks) async {
      await daemon.turn {
        $0.beside = { try self.answer($0, $1, $2) }
        $0.sites.signedIn = { account in self.signedIn(at: account) }
        $0.rulesBeside = RulesBeside(
          now: { self.turn { $0.rules } }, sign: { self.confirm($0) }, drop: { self.drop($0) })
      }
      links.atThePage.withLock { $0 = { try await self.page($0) } }
    }

    @discardableResult public func turn<Value: Sendable>(
      _ change: @Sendable (inout State) -> Value
    ) -> Value { state.withLock { change(&$0) } }

    /// The daemon says that a row changed, as it does in the transaction of the change.
    public func say(_ id: AccountId) async {
      guard let row = turn({ $0.rows.first { $0.id == id } }) else { return }
      await daemon.append(
        .connectionChanged(ConnectionChanged(accountId: id, rev: row.rev)), in: nil)
    }

    /// The accounts of a scene, and what comes of a sign-in in it.
    func fill(_ scene: String) {
      let rows = Self.several(now: SampleTime.now())
      turn { state in
        switch scene {
        case "connections":
          state.rows = rows
          Self.withTasks(&state)
        // A service of our own list at which nobody has looked for a long time.
        case "connections_old":
          state.rows = rows
          Self.withTasks(&state)
          if let last = state.rows.indices.last { state.rows[last].checkedLongAgo = true }
        case "connections_chat":
          state.rows = rows
          Self.withChat(&state)
        // Nothing is connected yet, and the owner closes the window of the service.
        case "connections_closed": state.outcome = .closed
        // A sign-in was lost, and the owner closes the window as well.
        case "connections_lost": (state.rows, state.outcome) = (rows, .closed)
        // A second sign-in at Google failed, and may still be listed there.
        case "connections_left":
          state.rows = rows
          state.rows[0].note =
            "An unfinished sign-in may still be listed at Google. Ending it there can end this connection too."
          state.rows[0].noteWhere =
            "Open myaccount.google.com, then Security, then your connections, and choose Xinu Bot."
        // Sites with an account each, one of them lost and one with a second account.
        case "sites":
          state.rows = rows + Self.sites
          state.services.append(Self.site)
        case "connections_telegram": Self.withTelegram(&state, now: SampleTime.now())
        case "connections_telegram_new": state.telegramGoesOn = true
        case "connections_choice":
          state.rows = rows
          state.outcome = .choice(.otherAccount, shown: "alex@example.com", takenIn: nil)
        default: break
        }
      }
    }

    // MARK: At the service

    /// The owner at the page: they say yes, and the browser goes where the service was told to send it.
    private func page(_ url: URL) async throws -> URL {
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
      let value = { (name: String) in items.first { $0.name == name }?.value ?? "" }
      let outcome = turn { state in
        state.pages += 1
        return state.outcome
      }
      if case .closed = outcome { throw CancellationError() }
      var back = URLComponents(string: value("redirect_uri"))
      back?.queryItems = [
        URLQueryItem(name: "state", value: value("state")),
        URLQueryItem(name: "code", value: "a-code"), URLQueryItem(name: "scope", value: "read"),
      ]
      guard let way = back?.url else { throw CancellationError() }
      guard way.scheme == "http" else { return way }
      let (_, answer) = try await Self.browser.data(from: way)
      guard let to = (answer as? HTTPURLResponse)?.value(forHTTPHeaderField: "Location"),
        let home = URL(string: to)
      else { throw CancellationError() }
      return home
    }

    /// It does not follow the address of an app.
    private final class Stays: NSObject, URLSessionTaskDelegate {
      func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
      ) async -> URLRequest? { nil }
    }
    private static let browser = URLSession(
      configuration: .ephemeral, delegate: Stays(), delegateQueue: nil)

    // MARK: The routes

    private func answer(_ method: String, _ path: String, _ body: JSONObject) throws -> Data? {
      let words = path.split(separator: "?")[0].split(separator: "/").map(String.init)
      let text: @Sendable (String) -> String? = { name in
        if case .string(let text) = body[name] { text } else { nil }
      }
      let op = method == "GET" ? nil : text("clientOpId")
      if let before = op.flatMap({ op in turn { $0.answered[op] } }) { return before }
      let result: (any Encodable, AccountId?)? = try state.withLock { state in
        switch (method, words.first, words.count) {
        case ("GET", "accounts", 1):
          let choices = path.split(separator: "?choices=").dropFirst().first.map(String.init)
          return (
            AccountsAnswer(
              accounts: state.rows, services: Self.shown(state),
              choices: choices.map { state.conversations[$0] ?? [] }), nil
          )
        case ("POST", "accounts", 1): return try Self.create(&state, body, text)
        case ("DELETE", "accounts", 2): return Self.remove(&state, words[1])
        case ("POST", "accounts", 3) where words[2] == "pause":
          Self.pause(&state, words[1], true)
          return (Empty(), words[1])
        // The pages of sites are those of the fake daemon.
        case ("POST", "accounts", 3)
        where words[2] == "reauth" && (try? Self.row(state, words[1]))?.service == Self.site.id:
          return nil
        case ("POST", "accounts", 3) where words[2] == "reauth":
          return (try Self.look(&state, words[1]), words[1])
        case ("POST", "accounts", 4) where words[3] == "start":
          return (try Self.start(&state, words[1], body), words[1])
        case ("POST", "accounts", 4) where words[3] == "finish":
          return (try Self.finish(&state, words[1], text), words[1])
        // The key of a model provider is for the daemon itself, and so is a rule that names no connector.
        case ("POST", "secrets", 2) where words[1].hasPrefix("connector."):
          let id = String(words[1].dropFirst("connector.".count))
          state.entered[id, default: [:]][text("entry") ?? "key"] = text("value")
          return (Empty(), nil)
        case ("POST", "policy", 2) where words[1] == "pending":
          guard let items = body["items"], let rules = Self.rules(items) else { return nil }
          if let done = Self.fewer(&state, rules) { return done }
          let change = Self.ask(&state, rules)
          return (
            PolicyPendingAnswer(
              pendingId: change.pendingId, diff: change.diff, diffDigest: change.diffDigest,
              policyVersion: 3), nil
          )
        default: return nil
        }
      }
      guard let (value, changed) = result else { return nil }
      if let changed {
        Task {
          await daemon.turn { _ = $0.plugIns.add(body, as: changed) }
          await say(changed)
        }
      }
      let answer = try JSONEncoder().encode(value)
      if let op { turn { $0.answered[op] = answer } }
      return answer
    }

    /// What is said before the first account of a service, or the first at work, is not said again.
    private static func shown(_ state: State) -> [ServiceView] {
      let has = { (service: String, space: Slug?) in
        state.rows.contains {
          $0.service == service && $0.words != .notFinished && (space ?? $0.space) == $0.space
        }
      }
      return state.services.map { service in
        var service = service
        if has(service.id, nil) { service.note = nil }
        if has(service.id, "work") { service.workNote = nil }
        return service
      }
    }

    private struct Empty: Encodable {}

    private static func refusal(_ reason: String, _ more: JSONObject = [:]) -> Refusal {
      Refusal(.conflict, nil, more.merging(["reason": .string(reason)]) { $1 })
    }

    static func change(
      _ state: inout State, _ id: AccountId, _ work: (inout ConnectionView) -> Void
    ) {
      guard
        let at = state.rows.firstIndex(where: { row in
          row.id == id || row.parts?.contains { $0.id == id } == true
        })
      else { return }
      work(&state.rows[at])
      state.rows[at].rev += 1
    }
    private static func row(_ state: State, _ id: AccountId) throws -> ConnectionView {
      guard
        let row = state.rows.first(where: { row in
          row.id == id || row.parts?.contains { $0.id == id } == true
        })
      else { throw Refusal(.notFound) }
      return row
    }

    private static func create(
      _ state: inout State, _ body: JSONObject, _ text: (String) -> String?
    ) throws -> (any Encodable, AccountId?) {
      if let reason = state.guardReason { throw refusal(reason) }
      if text("service") == "mcp.address" { return try addServer(&state, body, text) }
      if text("service") == site.id { return try addSite(&state, body, text) }
      if state.services.contains(where: { $0.id == text("service") && !$0.available }) {
        throw refusal("not_supported")
      }
      guard
        let service = state.services.first(where: {
          $0.id == text("service") || $0.parts?.contains { $0.id == text("service") } == true
        })
      else { throw refusal("not_supported") }
      let n = state.next()
      if let suite = text("suite"),
        let part = service.parts?.first(where: { $0.id == text("service") })
      {
        change(&state, suite) {
          $0.parts?.append(
            ConnectionPart(
              id: "acc_part_\(n)", service: part.id, name: part.name, words: "not_finished",
              paused: false))
          $0.canAdd = $0.canAdd?.filter { $0 != part.id }
        }
        return (AccountAnswer(accounts: [try row(state, suite)]), suite)
      }
      var wanted: [String]?
      if case .array(let parts) = body["parts"] {
        wanted = parts.compactMap { if case .string(let part) = $0 { part } else { nil } }
      }
      let parts = service.parts?.filter { wanted?.contains($0.id) ?? true }
      // One try for each service and space: a new one takes the place of the one that nobody finished.
      let space = text("space") ?? "personal"
      state.rows.removeAll {
        $0.words == .notFinished && $0.service == service.id && $0.space == space
      }
      var made = ConnectionView(
        id: "acc_\(n)", service: service.id, space: space,
        label: service.name, rev: 1, words: .notFinished, paused: false,
        next: service.signIn == .key ? .key : .signIn, deadlines: [], bots: ["poppy"],
        can: ConnectionCan(
          reads: parts?.flatMap(\.can.reads) ?? service.can?.reads ?? [],
          asks: parts?.flatMap(\.can.asks) ?? service.can?.asks ?? []))
      made.parts = parts?.enumerated().map {
        ConnectionPart(
          id: "acc_\(n)_\($0.offset)", service: $0.element.id, name: $0.element.name,
          words: "not_finished", paused: false)
      }
      made.canAdd = service.parts?.map(\.id).filter { id in parts?.contains { $0.id == id } != true
      }
      if service.setup == .once, let guide = service.guide {
        made.next = .guide
        made.step = ConnectionStep(guide: guide.id, n: 1, of: guide.steps.count)
      }
      state.rows.append(made)
      return (AccountAnswer(accounts: [made]), made.id)
    }

    private static func remove(_ state: inout State, _ id: AccountId) -> (any Encodable, AccountId?)
    {
      state.services.removeAll { $0.id == id && $0.canRemove == true }
      if state.rows.contains(where: { $0.id == id }) {
        state.rows.removeAll { $0.id == id && $0.words == .notFinished }
        change(&state, id) { ($0.words, $0.next, $0.reason) = (.removing, nil, nil) }
      } else {
        change(&state, id) { row in
          if let part = row.parts?.first(where: { $0.id == id }) {
            row.canAdd = (row.canAdd ?? []) + [part.service]
          }
          row.parts?.removeAll { $0.id == id }
        }
      }
      return (Empty(), id)
    }

    private static func pause(_ state: inout State, _ id: AccountId, _ isPaused: Bool) {
      change(&state, id) { row in
        if row.id == id {
          row.paused = isPaused
          row.words = isPaused ? .paused : .working
          row.next = isPaused ? .resume : nil
        }
        row.parts = row.parts?.map { part in
          var part = part
          if part.id == id { part.paused = isPaused }
          if row.id == id || part.id == id { part.words = isPaused ? "paused" : "working" }
          return part
        }
      }
    }

    /// The owner signed one change: a pause that it names ends, and a rule for a connector is in force.
    private func confirm(_ policy: OwnerPolicy) -> Bool {
      let ids: [AccountId]? = state.withLock { state in
        guard
          let at = state.rules.pending.firstIndex(where: {
            $0.pendingId == policy.pendingId && $0.says(policy.diffDigest)
          })
        else { return nil }
        let change = state.rules.pending.remove(at: at)
        // What a row asked for before the owner changed it is asked for no more.
        let signed = Set((change.items ?? []).map(\.key))
        let asked = Set(state.rows.compactMap(\.pendingId))
        state.rules.pending.removeAll { other in
          asked.contains(other.pendingId)
            && Set((other.items ?? []).map(\.key)).isSubset(of: signed)
        }
        return (change.items ?? []).compactMap { Self.signed(&state, $0) }
      }
      guard let ids else { return false }
      Task { for id in Set(ids) { await say(id) } }
      return true
    }

    private func drop(_ id: ProposalId) -> Bool {
      turn { state in
        let before = state.rules.pending.count
        state.rules.pending.removeAll { $0.pendingId == id }
        return state.rules.pending.count < before
      }
    }

    private static func signed(_ state: inout State, _ item: PolicyNow.Item) -> AccountId? {
      if item.key.hasPrefix("connection.") {
        let id = String(item.key.split(separator: ".")[1])
        pause(&state, id, false)
        return id
      }
      if let id = letIn(&state, item) { return id }
      if item.key.hasPrefix(chatKey) { return settle(&state, item) }
      if item.key.hasPrefix("telegram.") {
        let id = String(item.key.split(separator: ".")[1])
        state.rules.items.append(item)
        // The guide still says "signature" until the next check advances the step.
        change(&state, id) { $0.pendingId = nil }
        return id
      }
      state.rules.items.removeAll { $0.key == item.key }
      state.rules.items.append(item)
      // The daemon ends the set-up by itself.
      if item.key.hasPrefix("notes.") {
        let id = String(item.key.split(separator: ".")[1])
        change(&state, id) {
          ($0.words, $0.next, $0.step, $0.pendingId) = (.working, nil, nil, nil)
          $0.label = "On Desk"
        }
        return id
      }
      guard
        let row = state.rows.first(where: { row in
          row.settings.map { item.key == $0 || item.key.hasPrefix($0 + ":") } == true
        })
      else { return nil }
      let next = state.toolsAfter.removeValue(forKey: item.key).map { ask(&state, $0).pendingId }
      if next == nil, state.rules.pending.contains(where: { $0.pendingId == row.pendingId }) {
        return row.id
      }
      change(&state, row.id) {
        ($0.words, $0.next, $0.pendingId) = (.working, nil, next)
        $0.lastSync = Int(SampleTime.now().timeIntervalSince1970 * 1000)
      }
      return row.id
    }

    private static func addServer(
      _ state: inout State, _ body: JSONObject, _ text: (String) -> String?
    ) throws -> (any Encodable, AccountId?) {
      if case .object(let given)? = body["definition"], case .object(let named)? = given["plugIn"],
        case .string(let name)? = named["server"]
      {
        return add(&state, name, DemoRule.server("mcp:\(name)", address: "the bot's own Mac"), text)
      }
      guard case .object(let given)? = body["definition"],
        case .object(let servers)? = given["mcpServers"], let name = servers.keys.first,
        case .object(let server)? = servers[name], case .string(let address)? = server["url"],
        address.hasPrefix("https://")
      else { throw Refusal(.invalidArgument, "a server is reached over https") }
      return add(&state, name, DemoRule.server("mcp:\(name)", address: address), text)
    }
    private static func add(
      _ state: inout State, _ name: String, _ rule: DemoRule, _ text: (String) -> String?
    ) -> (any Encodable, AccountId?) {
      let thing = "mcp:\(name)"
      let asked = ask(&state, [rule])
      state.toolsAfter[thing] = DemoRule.tools(thing)
      let made = connector(
        "acc_\(state.next())", text("label") ?? name, thing, space: text("space") ?? "personal",
        waiting: asked.pendingId)
      state.rows.append(made)
      return (AccountAnswer(accounts: [made]), made.id)
    }

    struct Step: Encodable {
      var status = "step"
      var step: ConnectionStep
      var missing: String?
      var found: String?
      var url: String?
    }
    struct Ready: Encodable { let status = "ready" }

    private static func look(_ state: inout State, _ id: AccountId) throws -> any Encodable {
      let row = try row(state, id)
      guard let service = state.services.first(where: { $0.id == row.service }) else {
        throw refusal("not_supported")
      }
      if row.service == telegram.id, row.step != nil { return lookAtBot(&state, row) }
      if let at = row.step, service.signIn == .macPermission {
        if let missing = state.missingOnMac { return Step(step: at, missing: missing) }
        let step = ConnectionStep(guide: at.guide, n: at.of, of: at.of)
        if state.conversations[id] == nil {
          state.conversations[id] = [
            ConnectionChoice(id: "desk", title: "Desk", kind: "mac"),
            ConnectionChoice(id: "cloud", title: "iCloud", kind: "account"),
            ConnectionChoice(id: "house", title: "House", kind: "folder:cloud"),
            ConnectionChoice(id: "plain", title: "Notes", kind: "folder:cloud"),
            ConnectionChoice(id: "office", title: "Office", kind: "account"),
            ConnectionChoice(id: "work", title: "Work", kind: "folder:office"),
          ]
        }
        Self.change(&state, row.id) { $0.step = step }
        return Step(step: step, missing: "Allow this first. Nothing is read before that.")
      }
      if let at = row.step, let guide = service.guide {
        var n = at.n
        let entered = state.entered[row.id] ?? [:]
        if guide.steps[n - 1].kind == .enter, entered.isEmpty {
          return Step(step: at, missing: "Nothing was pasted yet.")
        }
        n += 1
        while n <= guide.steps.count, guide.steps[n - 1].kind == .check { n += 1 }
        let step = n > guide.steps.count ? nil : ConnectionStep(guide: at.guide, n: n, of: at.of)
        change(&state, row.id) {
          $0.step = step
          $0.next = step == nil ? .signIn : .guide
        }
        return step.map { Step(step: $0) as any Encodable } ?? Ready()
      }
      if service.signIn == .key, let entered = state.entered[row.id] {
        state.entered[row.id] = nil
        guard entered.values.contains(state.key) else {
          change(&state, row.id) { if $0.words != .working { $0.reason = "key_rejected" } }
          throw refusal("key_rejected")
        }
        return put(&state, row.id)
      }
      // Nobody is signed in, so there is nothing to look at.
      if row.words == .notFinished, row.own == nil || row.reason != nil {
        throw refusal(row.reason ?? "expired")
      }
      if row.words == .needsYou { throw refusal(row.reason ?? "expired") }
      return SignInAnswer(
        status: .connected, proof: SignInProof(account: row.label, item: state.item))
    }

    private static func start(_ state: inout State, _ id: AccountId, _ body: JSONObject) throws
      -> OAuthStart
    {
      let row = try row(state, id)
      guard case .object(let redirect) = body["redirect"], case .string(let kind) = redirect["kind"]
      else { throw Refusal(.invalidArgument) }
      var way = "xinubot://signed-in"
      if kind == "loopback", case .integer(let port) = redirect["port"] {
        way = "http://127.0.0.1:\(port)"
      }
      let secret = "state-\(state.next())"
      state.open = (secret, row.id, id)
      var page = URLComponents(string: state.signInPage)
      page?.queryItems = [
        URLQueryItem(name: "state", value: secret), URLQueryItem(name: "redirect_uri", value: way),
      ]
      return OAuthStart(
        url: page?.string ?? "", state: secret,
        expiresAt: Int(SampleTime.now().timeIntervalSince1970 * 1000) + 600_000, show: .open)
    }

    private static func finish(
      _ state: inout State, _ id: AccountId, _ text: (String) -> String?
    ) throws -> SignInAnswer {
      if let choiceId = text("choiceId") {
        guard let choice = state.choice, choice.id == choiceId else { throw Refusal(.conflict) }
        state.choice = nil
        change(&state, choice.row) { $0.next = .signIn }
        if text("choice") == "cancel" { throw refusal("denied_by_owner") }
        if text("choice") == "keep", case .choice(.otherAccount, _, _) = state.outcome {
          change(&state, choice.row) { $0.next = nil }
          return SignInAnswer(status: .connected)
        }
        let isMove = text("choice") == "move"
        change(&state, choice.row) {
          if isMove { $0.space = $0.space == "work" ? "personal" : "work" }
        }
        return put(&state, choice.row)
      }
      guard let open = state.open, open.state == text("state") else {
        throw refusal("finished")
      }
      state.open = nil
      var outcome = state.outcome
      switch text("error") {
      case nil: break
      case "closed": throw Refusal(.conflict)
      case "admin_consent_required": outcome = .refused("admin_must_approve")
      default: throw refusal("denied_by_owner")
      }
      switch outcome {
      case .granted, .closed: return put(&state, open.row)
      case .refused(let reason):
        change(&state, open.row) { row in
          if row.words != .working { row.reason = reason }
          if reason == "admin_must_approve", let last = row.parts?.indices.last {
            row.parts?[last].reason = reason
          }
        }
        throw refusal(reason)
      case .withoutLastPart:
        let answer = put(&state, open.row)
        change(&state, open.row) { row in
          guard let last = row.parts?.indices.last else { return }
          row.parts?[last].words = "not_finished"
          row.parts?[last].reason = "more_access_needed"
        }
        state.outcome = .granted
        return answer
      case .choice(let why, let shown, let taken):
        let id = "choice-\(state.next())"
        state.choice = (id, open.row)
        change(&state, open.row) { $0.next = .choose }
        return SignInAnswer(
          status: .pendingIdentity, choiceId: id, why: why, shown: shown, takenIn: taken,
          until: Int(SampleTime.now().timeIntervalSince1970 * 1000) + 600_000,
          choices: [.move, .keep, .cancel])
      }
    }

    private static func put(_ state: inout State, _ id: AccountId) -> SignInAnswer {
      let now = Int(SampleTime.now().timeIntervalSince1970 * 1000)
      // Whoever signs in again does it with the account that was there.
      let before = state.rows.first { $0.id == id && $0.lastSync != nil }?.label
      let account = before ?? state.account
      change(&state, id) { row in
        (row.words, row.reason, row.next, row.step) = (.working, nil, nil, nil)
        (row.label, row.lastSync, row.deadlines) = (account, now, [])
        row.parts = row.parts?.map { part in
          var part = part
          (part.words, part.reason) = (part.paused ? "paused" : "working", nil)
          return part
        }
      }
      return SignInAnswer(
        status: .connected, proof: SignInProof(account: account, item: state.item))
    }
  }

  // MARK: What there is

  extension DemoConnections {
    static let services: [ServiceView] = [
      google(.done),
      ServiceView(
        id: "microsoft", name: "Microsoft 365", aliases: ["outlook"], group: "suite",
        route: "built_in", setup: .once, minutes: 20,
        place: "Microsoft’s page for app registrations",
        signInLasts: 90, available: true,
        workNote: "For a work account your administrator will probably have to allow this first.",
        signIn: .oauth, redirect: .loopback, can: can(["mail", "calendar"]),
        parts: [
          ServicePart(id: "outlook-mail", name: "Mail", can: can(["mail"])),
          ServicePart(id: "outlook-calendar", name: "Calendar", can: can(["calendar"])),
        ],
        guide: ServiceGuide(
          id: "microsoft", name: "Microsoft 365", ownedBy: .personalAccount,
          steps: [
            GuideStep(
              say: "You see a list of apps, and it may be empty. Press “New registration”.",
              kind: .open, url: "https://entra.example.com"),
            GuideStep(
              say:
                "You see a form. Write Xinu Bot in the box “Name”. Then, of the kinds of account, choose the one that names any organisation and personal accounts.",
              kind: .open),
            GuideStep(
              say:
                "Lower in the same form you see “Redirect URI”. Choose “Public client” in the list, paste this address beside it and press “Register”.",
              kind: .copy, text: "http://localhost"),
            GuideStep(
              say:
                "You see the page of your new app. Copy what stands beside “Application (client) ID” and paste it here.",
              kind: .enter, entry: "client_id", secret: false),
            GuideStep(
              say:
                "That was all. Press “Check”, and Xinu Bot asks Microsoft whether it knows the ID.",
              kind: .check),
          ])),
      ServiceView(
        id: "notes", name: "Notes", aliases: [], group: "other", route: "mcp", setup: .none,
        available: true, signIn: .oauth, redirect: .appScheme,
        can: ConnectionCan(reads: ["your notes"], asks: ["changes a note"])),
      ServiceView(
        id: "apple_notes", name: "Apple Notes", aliases: [], group: "apple", route: "built_in",
        setup: .once, minutes: 1, place: "Your Mac", available: true,
        note:
          "Notes are read on your Mac, by the Xinu Bot app there, while it is open. Xinu Bot changes nothing in Notes.",
        signIn: .macPermission,
        can: ConnectionCan(reads: ["your notes in Apple's Notes"], asks: []),
        guide: ServiceGuide(
          id: "apple_notes", name: "Notes on your Mac", ownedBy: .personalAccount,
          steps: [
            GuideStep(
              say:
                "Open Xinu Bot on the Mac with your notes. macOS asks there once whether it may use Notes: choose Allow.",
              kind: .check),
            GuideStep(say: "Look through what your bots may read, and allow it.", kind: .check),
          ])),
      ServiceView(
        id: "lists", name: "Lists", aliases: [], group: "other", route: "built_in", setup: .none,
        available: true, signIn: .key,
        can: ConnectionCan(reads: ["your lists"], asks: ["adds to a list"]),
        keyPage: "https://lists.example.com/keys"),
      telegram,
      address,
      ServiceView(
        id: "imap", name: "Other mail", aliases: ["imap"], group: "mail", route: "built_in",
        setup: .none, available: true, signIn: .key, can: can(["mail"]),
        entries: [
          ServiceEntry(name: "address", label: "Address", secret: false),
          ServiceEntry(name: "password", label: "App password", secret: true),
          ServiceEntry(
            name: "server", label: "Server", secret: false, default: "imap.example.com"),
        ]),
      ServiceView(
        id: "mcp.harbour_bank", name: "Harbour Bank", aliases: ["Trésor"], group: "other",
        route: "mcp", setup: .none, available: false,
        note: "Harbour Bank lets no program of yours in, so nobody can connect it yet.",
        signIn: ServiceView.SignIn.none),
    ]

    /// `done`: another account of the owner has brought the set-up.
    public static func google(_ setup: ServiceView.Setup) -> ServiceView {
      ServiceView(
        id: "google", name: "Google", aliases: ["gmail"], group: "suite", route: "built_in",
        setup: setup, minutes: 15, place: "Google’s developer console",
        available: true,
        note:
          "Google will warn that it has not checked this app. That is expected, because the app is your own. Press “Advanced”, then “Go to Xinu Bot”.",
        signIn: .oauth, redirect: .loopback, can: can(["mail", "calendar"]),
        parts: [
          ServicePart(id: "gmail", name: "Mail", can: can(["mail"])),
          ServicePart(id: "google-calendar", name: "Calendar", can: can(["calendar"])),
        ],
        guide: ServiceGuide(
          id: "google", name: "Google", ownedBy: .personalAccount,
          steps: [
            GuideStep(
              say:
                "You see a form for a new project, which is only a name at Google. Write Xinu Bot in the box “Project name” and press “Create”.",
              kind: .open, url: "https://console.example.com/projectcreate"),
            GuideStep(
              say: "You see a window that says the client was created. Press “Download JSON”.",
              kind: .open),
            GuideStep(
              say: "A small file is in your downloads now. Press “Choose file” and pick it.",
              kind: .enter, entry: "client_id", secret: true, fromFile: .googleClientJson),
            GuideStep(
              say:
                "That was all. Press “Check”. Google will then warn that it has not checked this app. It is your own: go on over “Advanced” and “Go to Xinu Bot”.",
              kind: .check),
          ]))
    }

    static func can(_ parts: [String]) -> ConnectionCan {
      ConnectionCan(
        reads: parts.map { "your \($0)" },
        asks: parts.map { $0 == "mail" ? "sends mail" : "changes your calendar" })
    }

    /// A connection of a suite, as it is when it works.
    public static func connected(
      _ id: AccountId, _ label: String, space: Slug = "personal", service: String = "google",
      seen: Date? = SampleTime.now(), change: (inout ConnectionView) -> Void = { _ in }
    ) -> ConnectionView {
      let whole = services.first { $0.id == service }
      var row = ConnectionView(
        id: id, service: service, space: space, label: label, rev: 1, words: .working,
        paused: false, deadlines: [],
        lastSync: seen.map { Int($0.timeIntervalSince1970 * 1000) }, bots: ["poppy", "mara"],
        can: whole?.can ?? can([]))
      row.parts = whole?.parts?.map {
        ConnectionPart(
          id: "\(id)_\($0.id)", service: $0.id, name: $0.name, words: "working", paused: false)
      }
      if row.parts != nil { row.canAdd = [] }
      change(&row)
      // Every part lives from the one sign-in.
      if row.words == .needsYou || row.words == .paused {
        row.parts = row.parts?.map { part in
          var part = part
          part.words = row.words.rawValue
          return part
        }
      }
      return row
    }

    /// The page with one of everything.
    static func several(now: Date) -> [ConnectionView] {
      [
        connected("acc_home", "sam.rivera@example.com", seen: now.addingTimeInterval(-240)),
        connected("acc_firm", "sam@northwind.example", space: "work", service: "microsoft") {
          ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .signIn)
        },
        connected("acc_lists", "Groceries", service: "lists") {
          ($0.words, $0.paused, $0.next) = (.paused, true, .resume)
        },
        connected("acc_notes", "Notes", service: "notes") {
          ($0.words, $0.next, $0.lastSync) = (.notFinished, .signIn, nil)
        },
      ]
    }
  }
#endif
