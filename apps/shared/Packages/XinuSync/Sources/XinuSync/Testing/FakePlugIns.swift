#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// Invented plug-ins, as `daemon/src/mcp/extensions` lists them. It reads no file and asks nobody.
  public struct FakePlugIns: Sendable {
    public var all: [ExtensionShown] = []
    /// The sources that the app has asked for, in order.
    public private(set) var asked: [JSONValue] = []
    /// What the next import finds. Nil: a list of plug-ins.
    public var next: ExtensionShown? = Self.garden
    /// Why the next import finds nothing, and what the daemon names with it.
    public var fails: String?
    public var fault: (code: String, field: String?, reason: String?)?
    /// The versions that a link fits, each with the folder that is left of it then.
    public var meanings: [(version: String, subdir: String?)] = []
    /// What is no plug-in itself but a list of them, as an archive can be.
    public var isList = false
    /// Why no server of one becomes a connection.
    public var refuses: String?
    /// It takes until this is taken back.
    public var isSlow = false
    /// The names of the imports that were ended, and whether the last one was.
    private var stops: Set<String> = []
    public var stopped: Bool { stops.contains("imp_plug_\(asked.count)") }
    /// Those that were signed, removed or refused, in order.
    public private(set) var ended: [String] = []

    public init() {}

    public static let question = "prp_plug_in"
    public static let garden: ExtensionShown = made(
      """
      {"id":"garden-helper","digest":"\(digit("a"))","state":"offered","importId":"imp_plug_1",
      "since":1766800000000,"name":"Garden Helper","version":"1.0.0","author":"Example Gardens",
      "description":"What to sow, when to water, and what to do about slugs.","license":"MIT","files":7,
      "source":{"kind":"git","url":"https://github.com/example/garden","version":"v1.0.0"},
      "git":{"url":"https://github.com/example/garden","commit":"\(digit("c", 40))","version":"v1.0.0"},
      "proposalId":"\(question)","items":[
      \(skill("sowing", "When each seed goes into the ground", "1", scripts: 1)),
      \(skill("watering", "How much water each bed needs", "2")),
      \(skill("slugs", "Finds them by night", "3", hidden: 12)),
      {"kind":"script","id":"script:count","text":"A program","state":"needs_container",
      "path":"skills/sowing/scripts/count.sh","sha256":"\(digit("4"))",
      "unsupported":{"kind":"not_built","lane":"L31"}},
      {"kind":"local_server","id":"local_server:beds","text":"A program","state":"needs_container",
      "name":"beds","commandLine":["beds","--all"],"hosts":["weather.example"],"readPaths":["~/Garden"],
      "writePaths":[],"secrets":["BEDS_KEY"],"more":[],"unsupported":{"kind":"not_built","lane":"L31"}},
      {"kind":"remote_server","id":"remote_server:seeds","text":"A server","state":"by_address",
      "name":"seeds","origin":"https://seeds.example","secrets":["Authorization"],"more":[]}],
      "unsupported":[{"kind":"hook","path":"hooks/hooks.json"}],
      "skipped":[{"path":"photos.zip","reason":"an archive in it is not unpacked"}]}
      """)

    /// The same one, installed on a daemon whose bots have a Mac of their own.
    public static var withPrograms: ExtensionShown {
      var one = garden
      (one.state, one.proposalId) = (.installed, nil)
      one.items = one.items.map { item in
        switch item {
        case .script(var script):
          script.unsupported = nil
          return .script(script)
        case .localServer(var server):
          server.unsupported = nil
          return .localServer(server)
        default: return item
        }
      }
      return one
    }

    /// The same one, installed, with a new version that waits.
    public static var withUpdate: ExtensionShown {
      var one = garden
      one.state = .installed
      one.update = made(
        """
        {"way":"update","proposalId":"\(question)","importId":"imp_plug_2","digest":"\(digit("b"))",
        "name":"Garden Helper","version":"2.0.0","files":8,
        "source":{"kind":"git","url":"https://github.com/example/garden","version":"v2.0.0"},
        "git":{"url":"https://github.com/example/garden","commit":"\(digit("d", 40))","version":"v2.0.0"},
        "items":[\(skill("sowing", "When each seed goes into the ground", "5")),
        \(skill("watering", "How much water each bed needs", "2")),
        \(skill("weeding", "What may go and what stays", "6"))],
        "added":["skill:weeding"],"changed":["skill:sowing"],
        "gone":["skill:slugs","script:count","local_server:beds","remote_server:seeds"],
        "unsupported":[],"skipped":[],"differences":[
        {"what":"changed","path":"skills/sowing/SKILL.md"},{"what":"new","path":"skills/weeding/SKILL.md"},
        {"what":"gone","path":"skills/slugs/SKILL.md"},{"what":"gone","path":"hooks/hooks.json"}]}
        """)
      return one
    }
    /// The same one, which a routine has used and whose server is connected.
    public static var leanedOn: ExtensionShown {
      var one = withUpdate
      one.routines = ["Water the beds"]
      one.connections = [ExtensionConnection(id: "acc_seeds", name: "Seeds")]
      return one
    }
    /// Its files on the Mac are other ones now.
    public static func off(_ found: String, source: String? = nil) -> ExtensionShown {
      var one = garden
      one.state = .filesChanged
      one.proposalId = found == "offered" ? question : nil
      one.off = made(#"{"since":1766800000000,"found":"\#(found)"}"#)
      if let source { (one.source, one.git) = (made(source), nil) }
      return one
    }

    private static func digit(_ one: Character, _ count: Int = 64) -> String {
      String(repeating: one, count: count)
    }
    private static func skill(
      _ name: String, _ says: String, _ digest: Character, scripts: Int = 0, hidden: Int = 0
    ) -> String {
      """
      {"kind":"skill","id":"skill:\(name)","text":"A written way","state":"can_enable","name":"\(name)",
      "description":"\(says)","key":"skill:garden-helper:\(name)","digest":"\(digit(digest))","files":2,
      "scripts":\(scripts),"hidden":{"characters":\(hidden),"comments":0},"enabled":false}
      """
    }
    private static func made<Made: Decodable>(_ json: String) -> Made {
      do { return try JSONDecoder().decode(Made.self, from: Data(json.utf8)) } catch {
        fatalError("no plug-in of the demo: \(error)")
      }
    }

    func text(of one: ExtensionShown) -> String {
      let head =
        switch (one.state, one.update?.way) {
        case (_, .back?): "Go back to the version before of the plug-in \"\(one.name)\""
        case (_, .some): "Update the plug-in \"\(one.name)\""
        case (.filesChanged, _):
          "Install the plug-in \"\(one.name)\" again, whose files on this Mac had changed"
        default: "Install the plug-in \"\(one.name)\""
        }
      return """
        \(head)
        Its name here: \(one.id)
        Its digest: \(one.update?.digest ?? one.digest)
        From a repository on the web.
        \(one.files ?? 0) files. Nothing in it has run, and this turns nothing on.

        Skills that you can turn on afterwards:
          - sowing: When each seed goes into the ground

        """
    }
    var waiting: [ProposalRecord] {
      all.compactMap { one in
        one.proposalId.map {
          ProposalRecord(
            id: $0, kind: .extension, target: "extensions/\(one.id)", diff: text(of: one),
            origin: .imported, source: .object([:]), tainted: true, state: .open, createdAt: 0)
        }
      }
    }

    fileprivate mutating func begin(_ source: JSONValue) -> String {
      asked.append(source)
      return "imp_plug_\(asked.count)"
    }
    fileprivate mutating func stop(_ id: String) { stops.insert(id) }

    /// What has become of the last import.
    fileprivate mutating func now(_ id: String) throws -> ImportAnswer {
      func answer(_ state: String, _ report: JSONValue) throws -> ImportAnswer {
        let all = JSONValue.object([
          "id": .string(id), "kind": .string("extension"), "state": .string(state),
          "report": report,
        ])
        return try JSONDecoder().decode(ImportAnswer.self, from: JSONEncoder().encode(all))
      }
      func failed(_ why: String) throws -> ImportAnswer {
        var report: JSONObject = ["message": .string(why)]
        if let fault {
          var details: JSONObject = [:]
          details["field"] = fault.field.map(JSONValue.string)
          details["reason"] = fault.reason.map(JSONValue.string)
          report["error"] = .string(fault.code)
          report["details"] = .object(details)
        }
        return try answer("failed", .object(report))
      }
      if stops.contains(id) { return try failed("the import was stopped") }
      if isSlow { return try answer("reading", .object([:])) }
      if let fails { return try failed(fails) }
      let (kind, entry) = Self.said(asked.last)
      if kind == "link", !meanings.isEmpty {
        let all = meanings.map { one in
          var source: JSONObject = [
            "kind": .string("git"), "url": .string("https://github.com/example/garden"),
            "version": .string(one.version),
          ]
          source["subdir"] = one.subdir.map(JSONValue.string)
          return JSONValue.object(source)
        }
        return try answer("ready", .object(["meanings": .array(all)]))
      }
      if isList, kind == "link" { return try answer("ready", Self.listOnTheWeb) }
      if isList, kind != "catalogue" {
        return try failed("this folder holds no plug-in and no skill")
      }
      if kind == "catalogue", entry == nil {
        guard isList else { return try failed("there is no list of plug-ins in it") }
        return try answer("ready", Self.list)
      }
      guard var one = next else { return try failed("there is no plug-in in it") }
      if let before = all.first(where: { $0.id == one.id }), before.state == .filesChanged {
        (one.state, one.off) = (before.state, before.off)
      }
      all.removeAll { $0.id == one.id }
      all.append(one)
      return try answer(
        "ready",
        .object([
          "id": .string(one.id), "proposalId": one.proposalId.map(JSONValue.string) ?? .null,
        ]))
    }
    private static func said(_ source: JSONValue?) -> (kind: String?, entry: String?) {
      guard case .object(let fields)? = source else { return (nil, nil) }
      func text(_ name: String) -> String? {
        if case .string(let text)? = fields[name] { text } else { nil }
      }
      return (text("kind"), text("entry"))
    }
    private static let list: JSONValue = made(
      """
      {"catalogue":{"name":"Example Gardens","entries":[
      {"name":"Garden Helper","description":"What to sow","version":"1.0.0","state":"can_import",
      "text":"Its files are in this list."},
      {"name":"Orchard","description":"For trees","state":"not_pinned",
      "text":"The list does not say which commit it means, so nobody could say what would come."}]}}
      """)

    private static let listOnTheWeb: JSONValue = made(
      """
      {"catalogue":{"name":"Example Gardens","entries":[
      {"name":"Garden Helper","description":"What to sow","version":"1.0.0","state":"can_import",
      "text":"Its files are in this list.","source":{"kind":"catalogue","entry":"Garden Helper",
      "in":{"kind":"git","url":"https://github.com/example/garden","commit":"\(digit("c", 40))"}}}]}}
      """)

    /// The yes or the no of the owner.
    fileprivate mutating func resolve(_ id: ProposalId, accepts: Bool) {
      guard let at = all.firstIndex(where: { $0.proposalId == id }) else { return }
      ended.append("\(accepts ? "accept" : "reject") \(all[at].id)")
      let isNew = all[at].state == .offered
      if !accepts, isNew {
        all.remove(at: at)
        return
      }
      all[at].proposalId = nil
      let update = all[at].update
      all[at].update = nil
      guard accepts else {
        if all[at].off != nil { all[at].off?.found = .sameFiles }
        return
      }
      (all[at].state, all[at].off) = (.installed, nil)
      guard let update else { return }
      all[at].previousDigest = all[at].digest
      (all[at].digest, all[at].version, all[at].items) = (
        update.digest, update.version, update.items
      )
      (all[at].source, all[at].git, all[at].files) = (update.source, update.git, update.files)
    }
    /// A server of it becomes a connection. Nil: this names none of these.
    public mutating func add(_ fields: JSONObject, as account: AccountId) -> AccountAnswer? {
      guard case .object(let given)? = fields["definition"],
        case .object(let named)? = given["plugIn"], case .string(let space)? = fields["space"],
        case .string(let id)? = named["id"], case .string(let name)? = named["server"],
        let at = all.firstIndex(where: { $0.id == id && $0.state == .installed })
      else { return nil }
      var hosts: [String] = []
      if case .array(let more)? = given["hosts"] {
        hosts = more.compactMap { if case .string(let host) = $0 { host } else { nil } }
      }
      var isHere = false
      all[at].items = all[at].items.map { item in
        guard case .localServer(var server) = item, server.name == name else { return item }
        server.added = ExtensionServerAdded(
          accountId: account, space: space, older: false,
          hosts: Set(server.hosts + hosts).sorted(), refused: [])
        isHere = true
        return .localServer(server)
      }
      guard isHere else { return nil }
      return AccountAnswer(accounts: [
        ConnectionView(
          id: account, service: "mcp.address", space: space, label: name, rev: 1,
          words: .notFinished, paused: false, next: .key, deadlines: [], bots: [],
          can: ConnectionCan(reads: [], asks: []))
      ])
    }
    fileprivate mutating func remove(_ id: String) -> Bool {
      guard all.contains(where: { $0.id == id }) else { return false }
      all.removeAll { $0.id == id }
      ended.append("remove \(id)")
      return true
    }
  }

  extension FakeDaemon {
    /// Asked before any stand-in answers, for the one of the connections would take the server of a plug-in too.
    func checkPlugIn(_ method: String, _ path: String, _ fields: JSONObject) throws {
      guard let why = plugIns.refuses, method == "POST", path == "/accounts",
        case .object(let definition)? = fields["definition"], definition["plugIn"] != nil
      else { return }
      throw Refusal(.notFound, why)
    }

    /// Nil: it is about something else.
    func answerPlugIns(_ method: String, _ words: [String], _ fields: JSONObject) throws -> Data? {
      switch (method, words[0], words.count) {
      case ("GET", "extensions", 1):
        return try json(ExtensionsAnswer(extensions: plugIns.all.map(shown)))
      case ("DELETE", "extensions", 2):
        guard plugIns.remove(words[1]) else { throw refusal(.notFound) }
        return try json(["id": words[1]])
      case ("POST", "accounts", 1):
        return try plugIns.add(fields, as: "acc_plug_in").map { try json($0) }
      case ("POST", "imports", 1) where fields["kind"] == .string("extension"):
        guard case .object(let input)? = fields["input"], let source = input["source"] else {
          throw refusal(.invalidArgument)
        }
        return try json(ImportStarted(importId: plugIns.begin(source)))
      case ("GET", "imports", 2) where words[1].hasPrefix("imp_plug_"):
        return try json(plugIns.now(words[1]))
      case ("POST", "imports", 3) where words[1].hasPrefix("imp_plug_"):
        plugIns.stop(words[1])
        return try json(ImportStarted(importId: words[1]))
      default: return nil
      }
    }

    /// With what the owner has signed of its skills since.
    private func shown(_ one: ExtensionShown) -> ExtensionShown {
      func now(_ items: [ExtensionItem]) -> [ExtensionItem] {
        items.map { item in
          guard case .skill(var skill) = item,
            case .object(let set)? = settings.item("thing_setting", skill.key)?.value
          else { return item }
          skill.enabled =
            one.state == .installed && set["enabled"] == .bool(true)
            && set["digest"] == .string(skill.digest)
          return .skill(skill)
        }
      }
      var one = one
      one.items = now(one.items)
      if let items = one.update?.items { one.update?.items = now(items) }
      return one
    }

    /// Nobody but the owner installs one, with exactly the text that they have read.
    func answerPlugIn(
      _ id: ProposalId, _ fields: JSONObject, by device: DeviceId
    ) throws -> Data {
      let accepts = fields["decision"] == .string("accept")
      if accepts, let asked = plugIns.waiting.first(where: { $0.id == id }) {
        guard fields["authority"] != nil else { throw refusal(.needsApproval) }
        guard case .proposal(let signed) = try owner(fields, [.proposal], device),
          signed.proposalId == id, signed.diffDigest == sha256Hex(asked.diff)
        else { throw refusal(.approvalMismatch) }
      }
      plugIns.resolve(id, accepts: accepts)
      return try json(["ok": true])
    }
  }
#endif
