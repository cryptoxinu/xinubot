#if DEBUG
  import Foundation
  import XinuFeatures
  import XinuProtocol
  import XinuSigning
  import XinuSync

  /// One item of a change with what the daemon says of it, and the line that it writes about both.
  public struct DemoRule: Sendable {
    public var item: PolicyNow.Item
    public var before: JSONValue?
    public var lines: [String]

    public init(_ key: String, _ value: JSONValue, before: JSONValue? = nil, _ lines: [String] = [])
    {
      item = PolicyNow.Item(kind: "thing_setting", key: key, value: value)
      (self.before, self.lines) = (before, lines)
    }

    /// As `itemTexts` of the daemon has it.
    var text: String {
      let shown = { (value: JSONValue?) in
        value.flatMap { try? canonicalJson($0) } ?? "not set"
      }
      return
        (["\(item.kind) \(item.key): \(shown(before)) -> \(shown(item.value)) (loosens)"]
        + lines.map { "  \($0)" }).joined(separator: "\n")
    }

    public static func change(_ id: ProposalId, _ rules: [Self], notes: [String] = [])
      -> PolicyNow.Change
    {
      let diff = (rules.map(\.text) + notes).joined(separator: "\n")
      return PolicyNow.Change(
        pendingId: id, diff: diff, diffDigest: sha256Hex(diff), policyVersion: 3,
        items: rules.map(\.item))
    }

    static let digest = String(repeating: "5c", count: 32)

    public static func server(_ thing: String, address: String) -> Self {
      DemoRule(
        thing,
        .object([
          "digest": .string(digest), "enabled": .bool(true),
          "localSummary": .string(String(thing.dropFirst("mcp:".count))),
        ]), ["For: Poppy", "Address: \(address)", "Sign-in: none"])
    }

    /// A server that runs on the Mac of the bots, with a long command line.
    public static func local(_ thing: String) -> Self {
      DemoRule(
        thing,
        .object([
          "digest": .string(digest), "enabled": .bool(true), "localSummary": .string("tasks"),
        ]),
        [
          "For: Poppy",
          "Runs on this Mac: node servers/tasks/dist/index.js --store store/tasks.json --listen stdio --limit 200 --language en --workspace personal --verbose",
          "Copied from: Tools/servers/tasks", "Network: none",
          "Gets these secrets of its own: TASKS_TOKEN",
        ])
    }

    public static func tool(
      _ thing: String, _ name: String, _ description: String, takes: String, reads: Bool = false,
      before: String? = nil
    ) -> Self {
      let value = { (description: String, digest: String) -> JSONObject in
        [
          "toolDigest": .string(digest), "description": .string(description),
          "localSummary": .string("tasks \(name.replacingOccurrences(of: "_", with: " "))"),
          "readsPrivate": .bool(true),
        ]
      }
      var now = value(description, digest)
      if reads { now["effect"] = .string("read") }
      return DemoRule(
        "\(thing):\(name)", .object(now),
        before: before.map { .object(value($0, String(repeating: "4b", count: 32))) },
        ["Takes: \(takes)"])
    }

    public static func tools(_ thing: String) -> [Self] {
      [
        tool(thing, "list_tasks", "Lists the open tasks.", takes: "project? (string)", reads: true),
        tool(
          thing, "add_task", "Adds a task to a project.",
          takes: "title (string), project? (string), due? (string)"),
        tool(thing, "delete_task", "Deletes a task for good.", takes: "id (string)"),
      ]
    }
  }

  extension DemoConnections {
    static let address = ServiceView(
      id: "mcp.address", name: "Add by address", aliases: ["mcp"], group: "other", route: "mcp",
      setup: .none, available: true, signIn: .oauth, redirect: .loopback, can: toolsCan)
    private static let toolsCan = ConnectionCan(
      reads: ["what its tools bring"],
      asks: ["changes anything with a tool, unless you said \"Always\" for that tool"])

    /// Asks for a signature, as `POST /policy/pending` does.
    @discardableResult
    public static func ask(_ state: inout State, _ rules: [DemoRule], notes: [String] = [])
      -> PolicyNow.Change
    {
      let change = DemoRule.change("prp_\(state.next() + 1)", rules, notes: notes)
      state.rules.pending.append(change)
      return change
    }

    /// What the app asks for of a connection. Nil when it is about something else.
    static func rules(_ items: JSONValue) -> [DemoRule]? {
      guard let data = try? JSONEncoder().encode(items),
        let items = try? JSONDecoder().decode([PolicyNow.Item].self, from: data),
        !items.isEmpty,
        items.allSatisfy({ item in
          item.kind == "thing_setting"
            && ["mcp:", "connection.", "browser.account.", "notes.", chatKey].contains {
              item.key.hasPrefix($0)
            }
        })
      else { return nil }
      return items.map { DemoRule($0.key, $0.value) }
    }

    /// A row that says by itself what it is, as every connector does.
    public static func connector(
      _ id: AccountId, _ label: String, _ thing: String, space: Slug = "personal",
      waiting: ProposalId? = nil, change: (inout ConnectionView) -> Void = { _ in }
    ) -> ConnectionView {
      var row = ConnectionView(
        id: id, service: "mcp.address", space: space, label: label, rev: 1, words: .notFinished,
        paused: false, next: .signature, pendingId: waiting, deadlines: [], bots: ["poppy"],
        can: toolsCan)
      row.settings = thing
      row.own = ServiceView(
        id: "mcp.address", name: label, aliases: [], group: "other", route: "mcp", setup: .none,
        available: true, signIn: ServiceView.SignIn.none, can: toolsCan)
      change(&row)
      return row
    }

    /// One connector whose tools changed, for the page with one of everything.
    public static func withTasks(_ state: inout State) {
      let thing = "mcp:tasks"
      let rules = DemoRule.tools(thing)
      state.rules.items =
        [DemoRule.server(thing, address: "https://tasks.example.com/mcp").item]
        + rules.dropLast().map(\.item)
      // The server is what it was, and stands there because a tool of it is asked about.
      var server = DemoRule.server(thing, address: "https://tasks.example.com/mcp")
      server.before = server.item.value
      let asked = ask(
        &state,
        [
          server,
          DemoRule.tool(
            thing, "delete_task", "Deletes a task, and all tasks below it, for good.",
            takes: "id (string)", before: "Deletes a task for good."),
        ])
      state.rows.append(
        connector("acc_tasks", "Tasks", thing, waiting: asked.pendingId) {
          ($0.words, $0.next, $0.lastSync) = (
            .working, nil, Int(SampleTime.now().timeIntervalSince1970 * 1000)
          )
        })
    }
  }
#endif
