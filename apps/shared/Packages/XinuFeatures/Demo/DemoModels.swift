#if DEBUG
  import Foundation
  import Synchronization
  import XinuFeatures
  import XinuProtocol
  import XinuSigning
  import XinuSync

  /// The routes of the picker, of Automatic and of the sign-ins, as the daemon answers them, with invented accounts. It
  /// stands before the other stand-ins and leaves them what is not its own.
  public final class DemoModels: Sendable {
    public struct State: Sendable {
      public var signIns: [ModelSignIn] = DemoModels.signIns
      public var groups: [PickerGroup] = DemoModels.groups
      public var automatic = DemoModels.automatic
      public var now = "Automatic takes Sonnet 5.6 for an ordinary question."
      /// What is chosen at each place, by the words of its query. Without one it is Automatic.
      public var chosen: [String: ModelRef] = [:]
      /// The agent that each bot is kept to.
      public var agents: [Slug: BotAgent] = [:]
      public var lines: [JSONValue] = DemoModels.lines
      /// The look at everyone that counts. Another one makes the next yes a conflict.
      public var look = 1
      /// The key that every company takes.
      public var key = "good-key"
      /// The code that the page of a plan shows, where it shows one.
      public var code = "good#code"
      /// The program has looked at a code before it answers, so that the answer to it is a sign-in that works.
      public var looksAtOnce = false
      /// The Mac keeps a key aside.
      public var keepsAside = false
      /// The company does not answer, so a key cannot be tried.
      public var isSilent = false
      /// So many looks at a sign-in that waits, and then somebody has signed in.
      public var looksUntilSignedIn = 1
      /// What was put down for a signature, by its id.
      public fileprivate(set) var asked: [String: ModelAllowRequest] = [:]
      /// Nil: a Mac that knows of one account at a company.
      public var switching: AccountSwitching?
      /// Whose pause a signature ends, by the id of the change.
      fileprivate var resumed: [String: AccountId] = [:]
      public fileprivate(set) var changes: [String: String] = [:]
      public fileprivate(set) var secrets: [String: String] = [:]
      fileprivate var before: [String: ModelRef?] = [:]
      fileprivate var answered: [String: Data] = [:]
      fileprivate var count = 0

      fileprivate mutating func next() -> Int {
        count += 1
        return count
      }
    }

    private let state = Mutex(State())
    private let daemon: FakeDaemon

    public init(_ daemon: FakeDaemon) { self.daemon = daemon }

    public func install() async {
      await daemon.turn { daemon in
        let others = daemon.beside
        // Whoever asks is the daemon itself, so its settings are at hand.
        daemon.beside = { try self.answer($0, $1, $2) ?? others?($0, $1, $2) }
      }
    }

    @discardableResult public func turn<Value: Sendable>(
      _ change: @Sendable (inout State) -> Value
    ) -> Value { state.withLock { change(&$0) } }

    /// The states that the design has pictures of, and "models_accounts".
    public func fill(_ scene: String) {
      turn { state in
        switch scene {
        case "models_none":
          (state.signIns, state.groups) = ([], [])
          state.automatic.families = []
          state.automatic.words = "No models are available to Automatic here."
          state.now = "No model is set up yet."
        case "models_out": Self.takeOut(&state)
        case "models_careful":
          (state.automatic.isCareful, state.now) = (
            true, "Haiku 5.5, because today’s spending has reached $6.00."
          )
        case "models_accounts":
          (state.signIns, state.switching) = (Self.accounts, .manual)
        default: break
        }
      }
    }

    /// The strongest is at its limit, and the plan has lost its sign-in.
    private static func takeOut(_ state: inout State) {
      state.now = "Sonnet 5.6, because Opus 5.6 is at its limit until 18:00."
      state.groups[0].models[1].not = PickerModelNot(text: "At its limit until 18:00")
      state.groups[1].models[0].not = PickerModelNot(
        text: "Needs you to sign in again", help: .signIn)
      state.signIns[1].state = .lost
      state.signIns[1].text = "Signed out yesterday at 21:40. Sign in again"
    }

    // MARK: The routes

    private struct Empty: Encodable, Sendable {}

    private func answer(_ method: String, _ path: String, _ body: JSONObject) throws -> Data? {
      let parts = path.split(separator: "?", maxSplits: 1).map(String.init)
      let words = parts[0].split(separator: "/").map(String.init)
      // The key of one of these sign-ins, whose id its name ends with.
      let isSecret =
        words.first == "secrets" && words.last?.wholeMatch(of: /provider\..+\.acc_.+/) != nil
      let isOfOne = turn { state in
        state.signIns.contains { signIn in
          words == ["accounts", signIn.id, "pause"]
            || (words == ["policy", "pending"] && Self.resumes(signIn.id, body))
        }
      }
      guard words.first == "models" || isSecret || isOfOne else { return nil }
      let query = URLComponents(string: "x://x?" + (parts.count > 1 ? parts[1] : ""))?.queryItems
      let text = { (name: String) -> String? in
        if case .string(let text)? = body[name] { text } else { nil }
      }
      let op = method == "GET" ? nil : text("clientOpId")
      if let before = op.flatMap({ op in turn { $0.answered[op] } }) { return before }
      settleSigned()
      let result: (any Encodable & Sendable)? = try state.withLock { state in
        switch (method, words.dropFirst().joined(separator: "/"), words.count) {
        case ("GET", "picker", _):
          let asked = { (name: String) in query?.first { $0.name == name }?.value ?? "" }
          var answer = Self.picker(state, scope: asked("scope"))
          answer.agents = state.signIns.map(Self.agent)
          if asked("scope") == "bot" {
            answer.agent = state.agents[asked("id")] ?? Self.anyAgent
          }
          return answer
        case ("GET", "doors", _):
          Self.lookAgain(&state)
          return ModelDoorsAnswer(
            signIns: state.signIns, doors: Self.doors, accounts: Self.grouped(state))
        case ("POST", "pending", _): return self.resume(&state, body)
        case ("POST", _, 3) where words[0] == "accounts":
          for at in state.signIns.indices where state.signIns[at].id == words[1] {
            (state.signIns[at].state, state.signIns[at].text) = (.paused, "Paused")
            state.signIns[at].account?.status = .paused
            state.signIns[at].account?.words = "paused"
          }
          return JSONValue.object(["id": .string(words[1])])
        case ("POST", "choice", _):
          let made = try Self.choose(&state, body, at: text("scope") ?? "")
          // The page of a bot says it too, and that one is of the daemon itself.
          _ = try? daemon.assumeIsolated { try $0.choose(model: body) }
          return made
        case ("POST", "everyone/preview", _):
          return Self.preview(state, keepsOwn: body["keepPerBot"] != .bool(false), body)
        case ("POST", "everyone/apply", _):
          guard text("digest") == Self.digest(state.look) else { throw Refusal(.conflict) }
          return JSONValue.object(["changeId": .string(text("id") ?? "")])
        case ("POST", "everyone/undo", _):
          if let id = text("id"), let place = state.changes.removeValue(forKey: id) {
            state.chosen[place] = state.before.removeValue(forKey: id) ?? nil
          }
          return JSONValue.object(["left": .array([])])
        case ("POST", "agent", _): return try Self.keep(&state, body)
        case ("POST", "automatic", _): return try Self.bound(&state, body)
        case ("POST", "allow", _): return try self.ask(&state, body)
        case ("POST", _, 3) where words[1] == "doors":
          return ModelSignInAnswer(signIn: try Self.open(&state, words[2], text))
        case ("POST", _, 3) where words[1] == "sign-ins":
          return ModelSignInAnswer(signIn: try Self.act(&state, words[2], text))
        case ("DELETE", _, 3) where words[1] == "sign-ins":
          state.signIns.removeAll { $0.id == words[2] }
          return Empty()
        case ("POST", _, 2) where isSecret:
          if !state.keepsAside {
            guard !state.isSilent else { throw Refusal(.providerError) }
            guard text("value") == state.key else { throw Refusal(.providerAuth) }
          }
          state.secrets[words[1]] = text("value")
          return JSONValue.object(state.keepsAside ? ["waits": .bool(true)] : [:])
        default: return nil
        }
      }
      guard let result else { return nil }
      let answer = try JSONEncoder().encode(result)
      if let op { turn { $0.answered[op] = answer } }
      return answer
    }

    // MARK: The picker

    private static func picker(_ state: State, scope: String) -> ModelPickerAnswer {
      var (groups, automatic) = (state.groups, state.automatic)
      let chosen = state.chosen[scope]
      automatic.isChosen = chosen == nil
      guard let chosen else {
        return ModelPickerAnswer(
          now: state.now, space: "personal", automatic: automatic, groups: groups, agents: [])
      }
      var name = chosen.model
      for group in groups.indices {
        for at in groups[group].models.indices {
          let isIt = groups[group].models[at].ref == chosen
          groups[group].models[at].isChosen = isIt
          groups[group].models[at].answersNow = isIt
          if isIt { name = groups[group].models[at].name }
        }
      }
      return ModelPickerAnswer(
        now: "\(name), because you chose it here.", space: "personal", automatic: automatic,
        groups: groups, agents: [])
    }

    private static let anyAgent = BotAgent(
      elsewhere: false, efficient: false, words: "Any agent that you allow can answer.")

    private static func mayBeUsed(_ signIn: ModelSignIn) -> Bool { signIn.spaces?.isEmpty == false }

    private static func agent(_ signIn: ModelSignIn) -> AgentChoice {
      let not: PickerModelNot? =
        switch signIn.state {
        case .lost: PickerModelNot(text: "Needs a new sign-in", help: .signIn)
        case .paused: PickerModelNot(text: "Is paused")
        default:
          mayBeUsed(signIn)
            ? nil : PickerModelNot(text: "Personal may not use it yet", help: .allow)
        }
      return AgentChoice(
        profile: signIn.id, name: signIn.label, vendor: signIn.vendor,
        vendorName: signIn.vendorName, paid: signIn.paid == .plan ? .plan : .use, not: not)
    }

    /// As `daemon/src/model-control/picker-routes.ts`. What is left out stays as it is.
    private static func keep(_ state: inout State, _ body: JSONObject) throws -> ModelAgentAnswer {
      let asked = try JSONDecoder().decode(
        ModelAgentRequest.self, from: JSONEncoder().encode(body))
      var agent = state.agents[asked.bot] ?? anyAgent
      if body["only"] != nil { agent.only = asked.only?.value }
      if let only = agent.only {
        guard let signIn = state.signIns.first(where: { $0.id == only.profile }) else {
          throw Refusal(.invalidArgument)
        }
        guard mayBeUsed(signIn) else { throw Refusal(.providerNotAllowed) }
        agent.words = "Only \(only.model ?? signIn.label) answers."
      } else {
        agent.words = anyAgent.words
      }
      agent.elsewhere = agent.only != nil && asked.elsewhere ?? agent.elsewhere
      agent.efficient = asked.efficient ?? agent.efficient
      if agent.efficient { agent.words += " Small work goes to a small model." }
      state.agents[asked.bot] = agent
      return ModelAgentAnswer(agent: agent, changeId: "chg_\(state.next())")
    }

    private static func choose(_ state: inout State, _ body: JSONObject, at place: String) throws
      -> JSONValue
    {
      guard place != "everyone" else { throw Refusal(.invalidArgument) }
      let id = "chg_\(state.next())"
      (state.changes[id], state.before[id]) = (place, .some(state.chosen[place]))
      guard let asked = body["choice"] else {
        state.chosen[place] = nil
        return .object(["changeId": .string(id)])
      }
      guard case .object(let choice) = asked, case .array(let refs)? = choice["refs"] else {
        throw Refusal(.invalidArgument)
      }
      state.chosen[place] = try refs.first.map {
        try JSONDecoder().decode(ModelRef.self, from: JSONEncoder().encode($0))
      }
      return .object(["choice": .object(choice), "changeId": .string(id)])
    }

    private static func digest(_ look: Int) -> String { sha256Hex("look \(look)") }

    private static func preview(_ state: State, keepsOwn: Bool, _ body: JSONObject) -> JSONValue {
      let lines = state.lines.map { line -> JSONValue in
        guard !keepsOwn, case .object(var fields) = line, fields["keeps"] != nil else {
          return line
        }
        fields["keeps"] = nil
        return .object(fields)
      }
      return .object([
        "id": .string("chg_everyone_\(state.look)"), "digest": .string(digest(state.look)),
        "lines": .array(lines), "talks": .integer(3),
      ])
    }

    private static func bound(_ state: inout State, _ body: JSONObject) throws -> AutomaticState {
      let ids = { (name: String) -> [String] in
        guard case .array(let all)? = body[name] else { return [] }
        return all.compactMap { if case .string(let id) = $0 { id } else { nil } }
      }
      for at in state.automatic.families.indices {
        let family = state.automatic.families[at]
        if ids("off").contains(family.id) { state.automatic.families[at].isOn = false }
        if ids("on").contains(family.id) {
          guard !family.needsSignature else { throw Refusal(.needsApproval) }
          state.automatic.families[at].isOn = true
        }
      }
      if let first = body["askFirst"] {
        if case .string(let vendor) = first {
          state.automatic.askFirst = vendor
        } else {
          state.automatic.askFirst = nil
        }
      }
      if let from = body["carefulFromMicro"] {
        if case .integer(let micro) = from {
          (state.automatic.carefulFromMicro, state.automatic.carefulIsPreset) = (Int(micro), false)
        } else {
          (state.automatic.carefulFromMicro, state.automatic.carefulIsPreset) = (6_000_000, true)
        }
      }
      if case .bool(let isOn)? = body["strongToday"] {
        (state.automatic.strongToday, state.automatic.isCareful) = (isOn, !isOn)
      }
      if case .string(let way)? = body["switching"] {
        let switching = AccountSwitching(rawValue: way)
        (state.switching, state.automatic.switching) = (switching, switching)
      }
      if case .string(let first)? = body["firstAccount"] {
        guard
          let vendor = state.signIns.first(where: { $0.id == first && $0.paid == .plan })?.vendor
        else { throw Refusal(.notFound) }
        for at in state.signIns.indices
        where state.signIns[at].vendor == vendor && state.signIns[at].paid == .plan {
          let isFirst = state.signIns[at].id == first
          state.signIns[at].account?.role = isFirst ? .active : .backup
        }
      }
      return state.automatic
    }

    // MARK: Several accounts

    private static func grouped(_ state: State) -> ModelAccounts? {
      guard let switching = state.switching else { return nil }
      var groups: [ModelAccountGroup] = []
      for signIn in state.signIns where signIn.account != nil {
        let isPlan = signIn.paid == .plan
        let door = "\(signIn.vendor)-\(isPlan ? "plan" : "key")"
        if let at = groups.firstIndex(where: { $0.door == door }) {
          groups[at].accounts.append(signIn.id)
        } else {
          groups.append(
            ModelAccountGroup(
              name: isPlan && signIn.vendor == "openai" ? "ChatGPT" : signIn.vendorName,
              accounts: [signIn.id], door: door, maySwitch: isPlan))
        }
      }
      return ModelAccounts(
        switching: switching,
        terms:
          "Anthropic and OpenAI do not want several accounts used to get around their limits, and could limit or close them. With Manual nothing moves until you do it.",
        groups: groups,
        summary: state.signIns.compactMap { signIn in
          signIn.account.map { "\(signIn.label): \($0.words)" }
        }.joined(separator: "; "))
    }

    /// Two at Claude, of which one is at its limit, and one at each of two others.
    private static let accounts: [ModelSignIn] = {
      func plan(_ id: String, _ label: String, _ use: ModelAccountUse) -> ModelSignIn {
        var signIn = signIns[1]
        (signIn.id, signIn.label, signIn.account) = (id, label, use)
        (signIn.vendor, signIn.vendorName, signIn.plan) = ("claude", "Claude", "Max")
        return signIn
      }
      var (chat, key) = (signIns[1], signIns[2])
      chat.account = ModelAccountUse(
        status: .available, words: "62% left", leftPct: 62, requests: 18, inputTokens: 210_000,
        outputTokens: 12_000, costMicro: 0)
      key.account = ModelAccountUse(
        status: .available, words: "ready", requests: 0, inputTokens: 0, outputTokens: 0,
        costMicro: 0)
      return [
        plan(
          "acc_personal", "Claude Personal",
          ModelAccountUse(
            status: .exhausted, words: "at its limit, back in 2 h 14 min, at 01:00", leftPct: 0,
            requests: 420, inputTokens: 1_200_000, outputTokens: 80_000, costMicro: 0,
            role: .active)),
        plan(
          "acc_backup", "Claude Backup",
          ModelAccountUse(
            status: .available, words: "82% left", leftPct: 82, requests: 1, inputTokens: 900,
            outputTokens: 100, costMicro: 0, role: .backup)),
        chat, key,
      ]
    }()

    /// Whether this change, which waits for a signature, ends the pause of that one.
    private static func resumes(_ id: AccountId, _ body: JSONObject) -> Bool {
      guard case .array(let items)? = body["items"], case .object(let item)? = items.first else {
        return false
      }
      return item["key"] == .string("connection.\(id).paused") && item["value"] == .bool(false)
    }

    private func resume(_ state: inout State, _ body: JSONObject) -> JSONValue {
      let id = "prp_resume_\(state.next())"
      let signIn = state.signIns.first { Self.resumes($0.id, body) }
      let words = "Goes on with \(signIn?.label ?? "")."
      let diff = "+ \(words)"
      var change = FakeSettings.Waiting(id: id, diff: diff, words: [words], spaces: [])
      change.version = daemon.assumeIsolated { $0.settings.policyVersion }
      daemon.assumeIsolated { [change] in $0.set { $0.waiting.append(change) } }
      state.resumed[id] = signIn?.id
      return .object([
        "pendingId": .string(id), "diff": .string(diff),
        "diffDigest": .string(sha256Hex(diff)),
        "policyVersion": .integer(Int64(change.version ?? 0)),
      ])
    }

    // MARK: The signature

    /// It stands among the changes that wait, and opens its spaces once it is signed.
    private func ask(_ state: inout State, _ body: JSONObject) throws -> ModelAllowAnswer {
      var body = body
      if body["clientOpId"] == nil { body["clientOpId"] = .string("op") }
      let asked = try JSONDecoder().decode(
        ModelAllowRequest.self, from: JSONEncoder().encode(body))
      guard let signIn = state.signIns.first(where: { $0.id == asked.profile }) else {
        throw Refusal(.notFound)
      }
      let id = "prp_models_\(state.next())"
      let what =
        asked.every == true
        ? "every model of \(signIn.vendorName) through this sign-in"
        : (asked.models ?? []).joined(separator: " and ")
      let ends = asked.without ?? []
      let came = asked.spaces.map { "+ \($0) may use \(what)" }
      let went = ends.map { "- \($0) may use this sign-in" }
      let opens = asked.spaces.map { "\($0.capitalized) may use \(what)." }
      let closes = ends.map { "\($0.capitalized) may not use this sign-in any more." }
      var change = FakeSettings.Waiting(
        id: id, diff: (came + went).joined(separator: "\n"), words: opens + closes,
        spaces: Set(asked.trainsNotIn ?? (asked.trainsNot == true ? asked.spaces : [])))
      change.version = daemon.assumeIsolated { $0.settings.policyVersion }
      daemon.assumeIsolated { [change] in $0.set { $0.waiting.append(change) } }
      state.asked[id] = asked
      return ModelAllowAnswer(pendingId: id)
    }

    /// The word on training is stored for each space, and one that is new to the sign-in begins without it.
    private static func confirm(
      _ signIn: inout ModelSignIn, _ asked: ModelAllowRequest, had before: [Slug]
    ) {
      var open = Set(signIn.onlyPublic ?? (signIn.trainsNot == true ? [] : before))
      for space in asked.spaces {
        let isSaid = asked.trainsNotIn.map { $0.contains(space) } ?? asked.trainsNot
        if isSaid == true {
          open.remove(space)
        } else if isSaid == false || !before.contains(space) {
          open.insert(space)
        }
      }
      let left = (signIn.spaces ?? []).filter(open.contains)
      signIn.trainsNot = left.isEmpty ? true : nil
      signIn.onlyPublic = left.isEmpty ? nil : left
    }

    /// What waits no longer was signed.
    private func settleSigned() {
      let waiting = daemon.assumeIsolated { Set($0.settings.waiting.map(\.id)) }
      turn { state in
        for (id, account) in state.resumed where !waiting.contains(id) {
          state.resumed[id] = nil
          for at in state.signIns.indices where state.signIns[at].id == account {
            (state.signIns[at].state, state.signIns[at].text) = (.works, "Works")
            state.signIns[at].account?.status = .available
            state.signIns[at].account?.words = "ready"
          }
        }
        for (id, asked) in state.asked where !waiting.contains(id) {
          state.asked[id] = nil
          if asked.every == true || asked.without != nil,
            let at = state.signIns.firstIndex(where: { $0.id == asked.profile })
          {
            let before = state.signIns[at].spaces ?? []
            state.signIns[at].spaces = (before + asked.spaces.filter { !before.contains($0) })
              .filter { asked.without?.contains($0) != true }
            if !asked.spaces.isEmpty { Self.confirm(&state.signIns[at], asked, had: before) }
            if asked.noExtraUse == true { state.signIns[at].noExtraUse = true }
            Self.show(&state, state.signIns[at])
          }
          for at in state.automatic.families.indices
          where asked.models?.contains(state.automatic.families[at].ref?.model ?? "") == true {
            state.automatic.families[at].needsSignature = false
            state.automatic.families[at].isOn = true
          }
        }
      }
    }

    /// The models of a sign-in that is new. The invented ones have theirs from the start.
    private static func show(_ state: inout State, _ signIn: ModelSignIn) {
      guard var group = groups.first(where: { $0.vendor == signIn.vendor }),
        !state.groups.contains(where: { $0.vendor == signIn.vendor })
      else { return }
      for at in group.models.indices { group.models[at].ref.profile = signIn.id }
      state.groups.append(group)
      if state.automatic.families.isEmpty { state.automatic = automatic }
      state.now = "Automatic takes \(group.models.last?.name ?? "") for a quick question."
    }

    // MARK: The sign-ins

    private static func open(
      _ state: inout State, _ door: String, _ text: (String) -> String?
    ) throws -> ModelSignIn {
      guard let door = doors.first(where: { $0.id == door }) else { throw Refusal(.notFound) }
      if let address = text("address"), !address.hasPrefix("https://") {
        throw Refusal(.invalidArgument, "an address begins with https")
      }
      let id = "acc_model_\(state.next())"
      let isPlan = door.asks.contains(.plan)
      let company =
        door.id == "openai-plan"
        ? "OpenAI" : door.name.split(separator: " ").first.map(String.init) ?? door.name
      let label = isPlan ? "\(door.name) plan" : door.name
      var made = ModelSignIn(
        id: id, label: text("label") ?? label, vendor: company.lowercased(),
        vendorName: text("label") ?? company, paid: isPlan ? .plan : .use,
        state: isPlan ? .signedOut : .needsKey,
        text: isPlan ? "Nobody is signed in" : "Waits for its key", spaces: [])
      if isPlan {
        made.trainingAsk = "Training on my content is off in that account"
        made.trainingWhere = "In the app of the company: Settings, then Data controls."
        made.extraUseAsk =
          ["openai-plan", "antigravity-plan"].contains(door.id) ? creditsAsk : extraUseAsk
      } else {
        made.keyName = "provider.\(company.lowercased()).\(id)"
      }
      // No company that is known is there, whatever the owner calls it.
      if door.id == "address" { made.address = text("address").flatMap(URL.init(string:))?.host() }
      state.signIns.append(made)
      return made
    }

    /// The daemon asks again with a key that came since, and the program of a plan says when somebody has signed in.
    private static func lookAgain(_ state: inout State) {
      for at in state.signIns.indices {
        let signIn = state.signIns[at]
        if !state.keepsAside, let name = signIn.keyName,
          let key = state.secrets.removeValue(forKey: name)
        {
          guard key == state.key else { continue }
          (state.signIns[at].state, state.signIns[at].text) = (.works, "Works")
          state.signIns[at].models = 6
        }
        guard signIn.paid == .plan, signIn.takesCode != true,
          signIn.state == .waiting || signIn.state == .gettingReady
        else { continue }
        if state.looksUntilSignedIn > 0 {
          state.looksUntilSignedIn -= 1
        } else {
          letIn(&state.signIns[at])
        }
      }
    }

    /// Somebody has signed in.
    private static func letIn(_ signIn: inout ModelSignIn) {
      (signIn.state, signIn.text) = (.works, "Signed in. 100% left")
      (signIn.userCode, signIn.verificationUrl) = (nil, nil)
      (signIn.email, signIn.models) = ("s•••@example.com", 4)
      if signIn.vendor == "openai" { signIn.plan = "Plus" }
    }

    /// The page of one company takes a code, and that of the other shows one.
    private static func act(
      _ state: inout State, _ id: String, _ text: (String) -> String?
    ) throws -> ModelSignIn {
      guard let at = state.signIns.firstIndex(where: { $0.id == id }) else {
        throw Refusal(.notFound)
      }
      var signIn = state.signIns[at]
      switch text("act") {
      case "rename":
        guard let label = text("label"), !label.isEmpty else { throw Refusal(.invalidArgument) }
        guard !state.signIns.contains(where: { $0.id != id && $0.label == label }) else {
          throw Refusal(.invalidArgument, "another sign-in has this name")
        }
        signIn.label = label
      case "start":
        (signIn.state, signIn.text) = (.waiting, "Waits for you to sign in")
        // What was said of the account before is not said of the one that comes.
        (signIn.trainsNot, signIn.noExtraUse) = (nil, nil)
        signIn.verificationUrl = "https://signin.example.com/device"
        if signIn.vendor == "openai" {
          signIn.userCode = "WXYZ-1234"
        } else {
          signIn.takesCode = true
        }
      case "code":
        if text("code") == state.code {
          (signIn.state, signIn.text) = (.gettingReady, "Looks at the code")
          (signIn.takesCode, signIn.verificationUrl) = (nil, nil)
          if state.looksAtOnce { letIn(&signIn) }
        } else {
          signIn.text = "That code did not fit. Copy all of it from the page once more"
        }
      default:
        (signIn.state, signIn.text) = (.signedOut, "Nobody is signed in")
        (signIn.userCode, signIn.takesCode, signIn.verificationUrl) = (nil, nil, nil)
      }
      state.signIns[at] = signIn
      return signIn
    }

    // MARK: What there is

    /// What work in the background may use of the one plan.
    public static func leaves(now: Date) -> ModelLeavesAnswer {
      let newDay = Calendar.current.startOfDay(for: now).addingTimeInterval(86_400)
      return ModelLeavesAnswer(
        plans: [
          ModelLeavePlan(
            account: "acc_openai", label: "ChatGPT plan",
            says:
              "OpenAI advises a key for work that runs by itself, and describes a plan only for private use. It could limit your ChatGPT account.",
            fallbacks: [
              ModelLeaveFallback(work: .all(PlanLeaveAll()), next: "Haiku 5.5 with a paid key")
            ],
            leaves: [ModelLeave(work: .all(PlanLeaveAll()), turnsPerDay: 20, usedToday: 6)])
        ],
        routines: [
          ModelLeaveRoutine(bot: "mara", slug: "morning-brief", name: "Morning brief"),
          ModelLeaveRoutine(bot: "poppy", slug: "watch-prices", name: "Watch prices"),
        ], suggested: 20, newDayAt: newDay.millis)
    }

    public static let doors = [
      ModelDoor(id: "claude-plan", name: "Claude", asks: [.plan]),
      ModelDoor(id: "claude-key", name: "Claude key", asks: [.key]),
      ModelDoor(id: "antigravity-plan", name: "Google", asks: [.plan]),
      ModelDoor(id: "openai-plan", name: "ChatGPT", asks: [.plan]),
      ModelDoor(id: "openai-key", name: "OpenAI key", asks: [.key]),
      ModelDoor(
        id: "ambient-key", name: "Ambient key", asks: [.key, .address],
        address: "https://models.example.com/v1"),
      ModelDoor(id: "address", name: "Another address", asks: [.address, .name, .key]),
    ]

    static let extraUseAsk = """
      Paid extra use is off in my account, so this plan never costs more than its price
      """
    static let creditsAsk = """
      The automatic reload of credits is off in my account (Settings, then Usage), and no balance of bought credits is \
      left in it, so this plan never costs more than its price
      """

    public static let signIns = [
      ModelSignIn(
        id: "acc_claude", label: "Claude key", vendor: "claude", vendorName: "Claude", paid: .use,
        state: .works, text: "Works. $3.10 this month", models: 7, monthMicro: 3_100_000,
        spaces: ["personal"], trainsNot: true, usedBy: ["Mara"],
        keyName: "provider.anthropic.acc_claude"),
      ModelSignIn(
        id: "acc_openai", label: "ChatGPT plan", vendor: "openai", vendorName: "OpenAI",
        paid: .plan,
        state: .works, text: "Signed in. 62% left, full again at 18:00, shared with ChatGPT",
        models: 4, usedPct: 38, plan: "Plus", email: "s•••@example.com",
        trainingAsk: "Training on my content is off in that account",
        trainingWhere: "In the app of the company: Settings, then Data controls.",
        extraUseAsk: creditsAsk, spaces: ["personal"],
        trainsNot: true, noExtraUse: true),
      ModelSignIn(
        id: "acc_ambient", label: "Ambient key", vendor: "ambient", vendorName: "Ambient",
        paid: .use, state: .works, text: "Works", models: 2, spaces: [],
        keyName: "provider.ambient.acc_ambient"),
    ]

    private static func model(
      _ name: String, at signIn: Int, _ strength: PickerModel.Strength, _ goodFor: String,
      cost micro: Int? = nil, isNewest: Bool = true, answers: Bool = false,
      not: PickerModelNot? = nil
    ) -> PickerModel {
      let from = signIns[signIn]
      return PickerModel(
        ref: ModelRef(
          provider: from.vendor, model: name.lowercased().replacing(" ", with: "-"),
          profile: from.id),
        name: name, goodFor: goodFor, strength: strength,
        paid: from.paid == .plan ? .plan : .use, answerMicro: micro, isNewest: isNewest,
        isChosen: false, answersNow: answers, seesPictures: signIn != 2, not: not)
    }

    public static let groups = [
      PickerGroup(
        vendor: "claude", name: "Claude", paid: [.use],
        models: [
          model(
            "Fable 5.2", at: 0, .top, "The hardest work", cost: 90_000,
            not: PickerModelNot(
              text: "One of the most expensive, so you allow it by itself", help: .allow)),
          model("Opus 5.6", at: 0, .strong, "Hard work", cost: 55_000),
          model("Opus 5.1", at: 0, .strong, "Hard work", cost: 55_000, isNewest: false),
          model("Sonnet 5.6", at: 0, .middle, "Everyday work", cost: 33_000, answers: true),
          model("Haiku 5.5", at: 0, .small, "Quick questions", cost: 9_000),
        ]),
      PickerGroup(
        vendor: "openai", name: "OpenAI", paid: [.plan],
        models: [
          model("Astra 6.3", at: 1, .strong, "Hard work"),
          model("Luna 6.3", at: 1, .small, "Quick questions"),
        ]),
      PickerGroup(
        vendor: "ambient", name: "Ambient", paid: [.use],
        models: [
          model(
            "Open Frontier 3", at: 2, .strong, "Hard work", cost: 12_000,
            not: PickerModelNot(text: "Personal may not use it yet", help: .allow))
        ]),
    ]

    public static let automatic = AutomaticState(
      isChosen: true,
      words:
        "Small things go to Haiku 5.5, ordinary ones to Sonnet 5.6, hard ones to Opus 5.6.",
      families: [
        AutomaticFamily(
          id: "claude/fable", vendor: "claude", name: "Fable 5.2", strength: .top,
          goodFor: "The hardest work", answerMicro: 90_000, isOn: false, needsSignature: true,
          ref: groups[0].models[0].ref),
        AutomaticFamily(
          id: "claude/opus", vendor: "claude", name: "Opus 5.6", strength: .strong,
          goodFor: "Hard work", answerMicro: 55_000, isOn: true, needsSignature: false),
        AutomaticFamily(
          id: "claude/sonnet", vendor: "claude", name: "Sonnet 5.6", strength: .middle,
          goodFor: "Everyday work", answerMicro: 33_000, isOn: true, needsSignature: false),
        AutomaticFamily(
          id: "claude/haiku", vendor: "claude", name: "Haiku 5.5", strength: .small,
          goodFor: "Quick questions", answerMicro: 9_000, isOn: true, needsSignature: false),
      ], carefulFromMicro: 6_000_000, carefulIsPreset: true, dayLimitMicro: 10_000_000,
      isCareful: false, strongToday: false)

    private static func line(
      _ bot: String, _ name: String, from: String, to: String, _ more: JSONObject = [:]
    ) -> JSONValue {
      .object(
        [
          "bot": .string(bot), "name": .string(name), "space": .string("personal"),
          "from": .string(from), "to": .string(to),
        ].merging(more) { $1 })
    }
    public static let lines = [
      line("poppy", "Poppy", from: "Sonnet 5.6", to: "Opus 5.6"),
      line("mara", "Mara", from: "Haiku 5.5", to: "Haiku 5.5", ["keeps": .string("bot")]),
    ]
  }
#endif
