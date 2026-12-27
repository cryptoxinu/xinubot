#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuVerify

  /// A page of a site at which the owner signs a bot in, and what it does with a login.
  public struct FakeSite: Sendable {
    public var account: AccountId
    /// The page with its path, as the owner signs it.
    public var page: String
    public var isNew = false
    public var fields = ["username", "password"]
    public var canKeep: Bool?
    public var login = ["username": "sam@example.com", "password": "a-good-password"]
    /// The code that it asks for after the login. Nil: it asks for none.
    public var code: String?
    /// It shows no name, so the owner says themselves that it is them.
    public var hasNoName = false
    /// The page would get no login, and why.
    public var refuses: SignInWhy?
    /// What comes of the login whatever it is.
    public var ends: SignInWhy?
    /// So many answers of `/fill` are only that it goes on.
    public var slow = 0
    /// Whether the page asks for nothing any more when the owner says that they are done.
    public var isDone = true
    /// The time that is left, in seconds.
    public var lasts = 120

    public init(_ account: AccountId, page: String) {
      (self.account, self.page) = (account, page)
    }
  }

  /// The sign-ins at sites, as `daemon/src/credentials` answers them: one attempt for each account, a stage that takes
  /// each field once, and answers that are told once.
  public struct FakeSites: Sendable {
    public struct Typed: Sendable, Equatable {
      public let account: AccountId
      public let field: String
      public let value: String
    }
    struct Attempt: Sendable {
      enum Phase { case waiting, code, confirm, over }
      let id: String
      let card: CardId
      let device: DeviceId
      let endsAt: Millis
      var stage: String
      var stages: [String]
      var fields: [String]
      var got: [String: String] = [:]
      var token: String?
      var phase = Phase.waiting
      var codes = 0
      var answer: FillAnswer?
    }

    /// By the card that waits.
    public var pages: [CardId: FakeSite] = [:]
    /// The page that opens when the owner signs in again from Connections.
    public var opens: FakeSite?
    /// What went into a page, in its order.
    public internal(set) var typed: [Typed] = []
    /// The values that came for a field, also those that went nowhere.
    public internal(set) var taken: [Typed] = []
    public internal(set) var begun = 0
    public internal(set) var dropped: [String] = []
    /// The bodies that were signed.
    public internal(set) var signed: [OwnerSiteFill] = []
    /// What the owner answered on the cards.
    public internal(set) var answers: [JSONValue] = []
    /// Hears of an account at which somebody is signed in now.
    public var signedIn: (@Sendable (AccountId) -> Void)?
    var attempts: [String: Attempt] = [:]
    var ops: [String: String] = [:]
    var fills: [String: String] = [:]

    public init() {}

    static let words: [SignInWhy: String] = [
      .denied: "This sign-in was not released.",
      .expired: "This sign-in ended before anything was typed. Try again.",
      .challengeLost: "The page is gone. Ask your bot to sign in again.",
      .wrongPage:
        "The page is not on this site’s own address, so nothing was typed. Sign in there yourself.",
      .noForm: "There is no field for a password on this page. Open the page to sign in at first.",
      .rejected: "The site says that the name or the password is wrong.",
      .unconfirmed: "The site did not say whether you are signed in. Look at the page.",
      .needsCode: "The site wants a code. Type it here.",
      .hostLocked: "Your Mac is locked. Unlock it and try again.",
      .cancelled: "This sign-in was stopped.",
      .replaced: "Another of your devices signs in there now.",
      .pageChanged: "The page was loaded anew, so nothing was typed. Try again.",
      .accountChanged: "This connection is for another account now, so nothing was typed.",
      .toConfirm:
        "The site asks for no login any more. Look at the page, and tap Done when it is your account.",
    ]
    static func next(_ why: SignInWhy) -> SignInNext {
      switch why {
      case .needsCode: .code
      case .toConfirm: .done
      case .denied, .expired, .rejected, .hostLocked, .cancelled, .pageChanged: .again
      case .challengeLost, .accountChanged: .anew
      case .replaced: .leave
      default: .page
      }
    }
    static func answer(_ why: SignInWhy) -> FillAnswer {
      FillAnswer(ok: false, why: why, words: words[why] ?? why.rawValue, next: next(why))
    }
    static func refusal(_ why: SignInWhy, _ code: ErrorCode = .conflict) -> Refusal {
      Refusal(
        code, words[why],
        ["reason": .string(why.rawValue), "next": .string(next(why).rawValue)])
    }
    static func told(_ reason: String) -> Refusal {
      Refusal(.conflict, "this was taken already", ["reason": .string(reason)])
    }
  }

  extension FakeDaemon {
    /// Whether this route is one of a sign-in at a site.
    static func isOfSites(_ method: String, _ words: [String]) -> Bool {
      switch (method, words.first, words.count) {
      case ("POST", "accounts", 3): ["stage", "fill", "reauth"].contains(words[2])
      case (_, "secrets", 3...): words[1] == "stage"
      default: false
      }
    }

    func answerSites(_ method: String, _ words: [String], _ fields: JSONObject, _ device: DeviceId)
      throws -> Data
    {
      let text = { (name: String) -> String in
        if case .string(let text)? = fields[name] { text } else { "" }
      }
      let op = "\(device) \(text("clientOpId"))"
      switch (method, words.last) {
      case ("POST", "stage") where words[0] == "accounts":
        guard sites.ops.updateValue("stage", forKey: op) == nil else {
          throw FakeSites.told("told_once")
        }
        return try json(begin(words[1], card: text("card"), from: text("from"), device))
      case ("POST", "fill"):
        return try json(fill(words[1], fields, op, device))
      case ("POST", "reauth"): return try json(openPage(for: words[1]))
      case ("DELETE", _):
        guard var attempt = attempt(ofStage: words[2]) else {
          throw FakeSites.refusal(.expired, .notFound)
        }
        sites.dropped.append(words[2])
        if attempt.phase != .over {
          (attempt.phase, attempt.answer) = (.over, FakeSites.answer(.cancelled))
        }
        sites.attempts[attempt.id] = attempt
        return Data("{}".utf8)
      default:
        return try json(put(text("value"), as: words[3], in: words[2], op))
      }
    }

    private func attempt(ofStage stage: String) -> FakeSites.Attempt? {
      sites.attempts.values.first { $0.stages.contains(stage) }
    }

    private func begin(
      _ account: AccountId, card: CardId, from: String, _ device: DeviceId
    ) throws -> StageAnswer {
      guard let site = sites.pages[card], site.account == account,
        cards.contains(where: { $0.id == card && $0.state == .open })
      else { throw FakeSites.refusal(.challengeLost) }
      let at = now().millis
      let stage = id("stg")
      if from == "code" {
        guard
          var attempt = sites.attempts.values.first(where: {
            $0.card == card && $0.phase == .code && $0.device == device
          })
        else { throw FakeSites.told("no_code") }
        (attempt.stage, attempt.token, attempt.got) = (stage, nil, [:])
        attempt.fields = ["code"]
        attempt.stages.append(stage)
        sites.attempts[attempt.id] = attempt
        return StageAnswer(
          stageId: stage, attempt: attempt.id, address: site.page, isNew: false, fields: ["code"],
          until: min(attempt.endsAt + 180_000, at + 120_000))
      }
      if let why = site.refuses { throw FakeSites.refusal(why) }
      for (key, old) in sites.attempts where old.card == card && old.phase != .over {
        sites.attempts[key]?.phase = .over
        sites.attempts[key]?.answer = FakeSites.answer(
          old.device == device ? .cancelled : .replaced)
      }
      sites.begun += 1
      let attempt = FakeSites.Attempt(
        id: id("att"), card: card, device: device, endsAt: at + site.lasts * 1000, stage: stage,
        stages: [stage], fields: site.fields)
      sites.attempts[attempt.id] = attempt
      return StageAnswer(
        stageId: stage, attempt: attempt.id, address: site.page, isNew: site.isNew,
        fields: site.fields, until: attempt.endsAt, canKeep: site.canKeep)
    }

    private func put(
      _ value: String, as field: String, in stage: String, _ op: String
    ) throws -> StageFieldAnswer {
      if let before = sites.ops[op] {
        guard before == "code", let answer = attempt(ofStage: stage)?.answer else {
          throw FakeSites.told(before == "code" ? "under_way" : "told_once")
        }
        return StageFieldAnswer(result: answer)
      }
      guard var attempt = attempt(ofStage: stage), attempt.stage == stage else {
        throw FakeSites.refusal(.expired, .notFound)
      }
      guard attempt.phase == .waiting || attempt.phase == .code else {
        throw FakeSites.refusal(attempt.answer?.why ?? .expired, .notFound)
      }
      guard attempt.fields.contains(field), attempt.token == nil, !value.isEmpty else {
        if attempt.phase != .code { (attempt.phase, attempt.answer) = (.over, nil) }
        sites.attempts[attempt.id] = attempt
        throw Refusal(.invalidArgument, "a field has 1 to 1024 bytes")
      }
      guard let site = sites.pages[attempt.card] else { throw FakeSites.refusal(.challengeLost) }
      sites.taken.append(.init(account: site.account, field: field, value: value))
      attempt.got[field] = value
      defer { sites.attempts[attempt.id] = attempt }
      guard field != "code" else {
        sites.ops[op] = "code"
        sites.typed.append(.init(account: site.account, field: field, value: value))
        attempt.codes += 1
        let isRight = value == site.code
        let answer =
          isRight
          ? end(site, attempt.card, attempt.device)
          : FakeSites.answer(attempt.codes < 3 ? .needsCode : .unconfirmed)
        attempt.answer = answer
        if isRight || attempt.codes == 3 { attempt.phase = .over }
        return StageFieldAnswer(result: answer)
      }
      sites.ops[op] = "field"
      guard Set(attempt.got.keys) == Set(attempt.fields) else { return StageFieldAnswer() }
      attempt.token = Wire.nonce()
      return StageFieldAnswer(token: attempt.token)
    }

    /// Whoever sends the same request again hears how it went, and nothing is typed twice.
    private func fill(
      _ account: AccountId, _ fields: JSONObject, _ op: String, _ device: DeviceId
    ) throws -> FillAnswer {
      let known = sites.fills[op]
      if known == nil {
        guard case .siteFill(let body) = try owner(fields, [.siteFill], device) else {
          throw refusal(.approvalMismatch)
        }
        guard var attempt = sites.attempts[body.attempt], attempt.phase == .waiting,
          attempt.device == device, let site = sites.pages[attempt.card]
        else {
          throw FakeSites.refusal(sites.attempts[body.attempt]?.answer?.why ?? .expired)
        }
        guard now().millis < attempt.endsAt else { throw FakeSites.refusal(.expired) }
        guard body.account == account, site.account == account, body.address == site.page,
          body.token == attempt.token
        else {
          sites.attempts[attempt.id]?.phase = .over
          throw refusal(.approvalMismatch)
        }
        sites.signed.append(body)
        sites.fills[op] = attempt.id
        for field in attempt.fields {
          sites.typed.append(
            .init(account: account, field: field, value: attempt.got[field] ?? ""))
        }
        attempt.phase = .over
        let isRight = attempt.fields.allSatisfy { attempt.got[$0] == site.login[$0] }
        if let why = site.ends {
          attempt.answer = FakeSites.answer(why)
        } else if !isRight {
          attempt.answer = FakeSites.answer(.rejected)
        } else if site.code != nil {
          (attempt.phase, attempt.answer) = (.code, FakeSites.answer(.needsCode))
        } else {
          attempt.answer = end(site, attempt.card, attempt.device)
        }
        if body.keep, attempt.answer?.ok == true { attempt.answer?.kept = false }
        attempt.got = [:]
        sites.attempts[attempt.id] = attempt
      }
      guard let id = sites.fills[op], let attempt = sites.attempts[id] else {
        throw refusal(.notFound)
      }
      if let left = sites.pages[attempt.card]?.slow, left > 0 {
        sites.pages[attempt.card]?.slow = left - 1
        throw refusal(.timeout)
      }
      return attempt.answer ?? FakeSites.answer(.expired)
    }

    private func end(_ site: FakeSite, _ card: CardId, _ device: DeviceId) -> FillAnswer {
      if site.hasNoName { return FakeSites.answer(.toConfirm) }
      resolve(card, by: device)
      sites.signedIn?(site.account)
      return FillAnswer(ok: true, words: "You are signed in.")
    }

    /// "Done" on the card: the page is looked at, and the card stays while it still asks for a login.
    func answered(site card: CardRecord, _ answer: JSONValue?, by device: DeviceId) {
      if let answer { sites.answers.append(answer) }
      guard let site = sites.pages[card.id] else { return resolve(card.id, by: device) }
      guard case .object(let said)? = answer, said["action"] == .string("done"), !site.isDone else {
        resolve(card.id, by: device)
        if case .object(let said)? = answer, said["action"] == .string("done") {
          sites.signedIn?(site.account)
        }
        return
      }
    }

    /// The page opens for the owner without a run. A repeat gives the card that waits already.
    private func openPage(for account: AccountId) throws -> SignInAnswer {
      if let (card, _) = sites.pages.first(where: { id, site in
        site.account == account && cards.contains { $0.id == id && $0.state == .open }
      }), let body = cards.first(where: { $0.id == card })?.body, case .signIn(let ask) = body {
        return SignInAnswer(status: .onPage, until: ask.site?.until, card: card, site: ask.site)
      }
      guard var site = sites.opens, let thread = threads.first else { throw refusal(.unsupported) }
      site.account = account
      let page = Self.page(of: site, until: now().millis + 15 * 60_000)
      let card = CardRecord(
        id: id("crd"), threadId: thread.id, state: .open, createdBy: .engine,
        body: .signIn(
          SignInCard(
            accountId: account, reason: "expired", name: page.label, of: .site, site: page)))
      sites.pages[card.id] = site
      add(card: card)
      return SignInAnswer(status: .onPage, until: page.until, card: card.id, site: page)
    }

    /// What a card says of such a page: its site, and no path.
    public nonisolated static func page(
      of site: FakeSite, label: String? = nil, until: Millis, asksSame: Bool? = nil
    ) -> SitePage {
      let url = URLComponents(string: site.page)
      let host = url?.encodedHost ?? ""
      return SitePage(
        label: label ?? host, address: "https://\(host)", computer: "cmp_browser_personal",
        tab: "lse_01JZ0000000000000000000001", until: until, asksSame: asksSame)
    }
  }
#endif
