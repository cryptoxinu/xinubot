import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

/// The other end of a real socket pair.
final class Wire: Sendable {
  let channel: LineChannel
  let end: Task<LineChannel.End, Never>
  private let answers: AsyncStream<Data>
  init(_ service: HelperService) {
    var ends: [Int32] = [0, 0]
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    channel = LineChannel(descriptor: ends[0])
    answers = channel.lines
    let theirs = LineChannel(descriptor: ends[1])
    end = Task { await service.serve(theirs) }
  }
  func send(_ line: String) { channel.send(Data(line.utf8)) }
  func next() async -> JSONObject? {
    for await line in answers {
      return try? JSONDecoder().decode(JSONValue.self, from: line).fields
    }
    return nil
  }
  func call(_ method: String, _ params: JSONValue) async throws -> JSONObject {
    let message: JSONObject = [
      "jsonrpc": .string("2.0"), "id": .integer(1), "method": .string(method), "params": params,
    ]
    channel.send(try JSONEncoder().encode(JSONValue.object(message)))
    return await next() ?? [:]
  }
  func greet() async throws {
    let answer = try await call(
      "system.health", .object(["schemaVersion": .integer(Int64(protocolVersion))]))
    #expect(answer["result"] != nil)
  }
  func close() async {
    channel.close(.exit)
    _ = await end.value
  }
}

private func errorCode(_ answer: JSONObject) -> String? {
  answer.object("error").object("data")["code"]?.text
}

private struct Spy: NamespaceHandling {
  let calls: @Sendable (HelperMethod, JSONValue) -> Void
  func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    calls(method, params)
    return .object(["notes": .array([])])
  }
}

@Suite("fake-parity") struct FakeParityTests {
  @Test func theRecordedScriptGivesTheSameAnswers() async throws {
    let script = try JSONDecoder().decode(
      JSONValue.self, from: repoFile("daemon/test/helper/parity.json")
    ).fields
    let host = try TestHost()
    for (name, value) in script.object("secrets") {
      host.vault.items.withLock { $0[name] = Data(value.text!.utf8) }
    }
    try host.state.change { state in
      state.switches = Set(script.object("switches").filter { $0.value == .bool(true) }.keys)
    }
    let wire = Wire(host.service)
    let steps = script["steps"]!.items!
    #expect(steps.count > 30)
    for step in steps.map(\.fields) {
      let method = step["method"]!.text!
      let answer = try await wire.call(method, step["params"]!)
      if case .object(let error)? = step["error"] {
        #expect(errorCode(answer) == error["code"]?.text, "\(method)")
        if let details = error["details"] {
          #expect(answer.object("error").object("data")["details"] == details, "\(method)")
        }
        continue
      }
      let result = answer.object("result")
      for (name, value) in step.object("result") { #expect(result[name] == value, "\(method)") }
      if let bundle = step["bundle"] {
        let text = try #require(result["value"]?.text)
        #expect(try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)) == bundle)
      }
    }
    await wire.close()
  }
}

@Suite("schema-fuzz") struct SchemaFuzzTests {
  @Test func hostileLinesReachNoHandler() async throws {
    let reached = Mutex(0)
    let host = try TestHost(handlers: ["apple.notes": Spy { _, _ in reached.withLock { $0 += 1 } }])
    try host.state.change { $0.switches = ["apple.notes"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let lines = [
      "", "null", "[]", "{}", "\"a\"", "{", "\u{0}", "é\u{FFFF}",
      #"{"jsonrpc":"2.0","method":"apple.notes.list","params":{}}"#,
      #"{"jsonrpc":"1.0","id":1,"method":"apple.notes.list","params":{}}"#,
      #"{"jsonrpc":"2.0","id":{},"method":"apple.notes.list","params":{}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":[]}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":{"limit":1.5}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":{"limit":101}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":{"limit":1e400}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":{"script":"x"}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list ","params":{}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"daemon.pause","params":{}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","parans":{"limit":0}}"#,
      String(repeating: "[", count: 5000),
    ]
    for line in lines { wire.send(line) }
    var random = SystemRandomNumberGenerator()
    var sent = lines.count
    let good = Array(
      #"{"jsonrpc":"2.0","id":1,"method":"apple.notes.list","params":{"limit":0}}"#.utf8)
    for _ in 0..<500 {
      var bytes = good
      for _ in 0..<Int.random(in: 1...6, using: &random) {
        bytes[Int.random(in: 0..<bytes.count, using: &random)] =
          UInt8.random(in: 128...255, using: &random)
      }
      wire.channel.send(Data(bytes))
      sent += 1
    }
    // Every one of them gets a refusal.
    var answered = 0
    while answered < sent {
      let answer = try #require(await wire.next())
      #expect(answer["error"] != nil)
      answered += 1
    }
    #expect(reached.withLock { $0 } == 0)
    try await wire.greet()
    await wire.close()
  }

  @Test func aScriptInATextStaysText() async throws {
    let seen = Mutex<JSONValue?>(nil)
    let host = try TestHost(
      handlers: ["apple.notes": Spy { _, params in seen.withLock { $0 = params } }])
    try host.state.change { $0.switches = ["apple.notes"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let text = "\"; do shell script \"x\" --\n$(id) `id` \\u0000"
    _ = try await wire.call("apple.notes.list", .object(["text": .string(text)]))
    #expect(seen.withLock { $0 } == .object(["text": .string(text)]))
    await wire.close()
  }

  @Test func aLineThatIsTooLongEndsTheChannel() async throws {
    let wire = Wire(try TestHost().service)
    wire.channel.send(Data(repeating: 32, count: LineChannel.maxLine + 1))
    #expect(await wire.end.value == .rejected)
  }

  @Test func anotherVersionEndsTheChannel() async throws {
    let wire = Wire(try TestHost().service)
    let answer = try await wire.call("system.health", .object(["schemaVersion": .integer(99)]))
    #expect(errorCode(answer) == "unsupported")
    #expect(await wire.end.value == .version)
  }
}

@Suite("channel-closed") struct ChannelTests {
  @Test func whatTheChannelHeldEndsWithIt() async throws {
    let host = try TestHost()
    let wire = Wire(host.service)
    try await wire.greet()
    _ = try await wire.call(
      "system.keep_awake",
      .object(["on": .bool(true), "reason": .string("run"), "ttlSeconds": .integer(60)]))
    #expect(host.sleep.held.withLock { $0.count } == 1)
    let clock = host.clock
    let ended = Mutex(false)
    host.prompts.says {
      do { try await clock.sleep(seconds: 100_000) } catch {
        ended.withLock { $0 = true }
        throw error
      }
      return true
    }
    wire.send(
      #"{"jsonrpc":"2.0","id":2,"method":"system.local_auth","params":{"purpose":{"kind":"start"}}}"#
    )
    await until { clock.sleepers == 2 }
    await wire.close()
    await until { ended.withLock { $0 } }
    #expect(host.sleep.held.withLock { $0.isEmpty })
  }

  @Test func aWaitingQuestionToTheDaemonFails() async throws {
    var ends: [Int32] = [0, 0]
    #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    let ours = LineChannel(descriptor: ends[0])
    let theirs = LineChannel(descriptor: ends[1])
    let peer = RpcPeer(channel: ours, clock: TestClock()) { _, _ in .null }
    let run = Task { await peer.run() }
    async let answer = lateCode { try await peer.ask(.daemonStatus, .object([:])) }
    for await _ in theirs.lines { break }
    theirs.close(.exit)
    #expect(await answer == .toolFailed)
    #expect(await run.value == .exit)
  }
}

@Suite("secrets") struct SecretTests {
  private let secrets: Secrets
  private let vault = MemoryVault()
  init() { secrets = Secrets(vault: vault) }

  @Test func theIdentityIsMadeOnceAndNeverReplaced() throws {
    let first = try secrets.get("daemon.identity")
    #expect(try secrets.get("daemon.identity") == first)
    #expect(try Secrets(vault: vault).get("daemon.identity") == first)
    #expect(code { try secrets.put("daemon.identity", .string("x")) } == .policyBlocked)
    #expect(code { try secrets.store("daemon.identity", "{}") } == .policyBlocked)
    #expect(code { try secrets.delete("daemon.identity") } == .policyBlocked)
    #expect(try secrets.list().isEmpty)
  }

  @Test func beforeTheFirstUnlockThereIsNoBlankKey() {
    vault.isLocked.withLock { $0 = true }
    #expect(code { try secrets.get("daemon.identity") } == .hostLocked)
    #expect(vault.items.withLock { $0.isEmpty })
  }

  @Test(arguments: [
    "", "provider", "provider.", "provider.a.b", "provider.a/b", "provider.é", "site.a", "other.a",
    "daemon.identity ", "daemon", "state", "provider.-a",
  ])
  func otherNamesDoNotExist(name: String) {
    #expect(code { try secrets.get(name) } == .policyBlocked)
    #expect(code { try secrets.put(name, .string("x")) } == .policyBlocked)
    #expect(code { try secrets.store(name, "{}") } == .policyBlocked)
    #expect(code { try secrets.delete(name) } == .policyBlocked)
  }

  @Test func aSitePasswordIsSetAndNeverRead() throws {
    try secrets.put("site.acc1.password", .string("canary"))
    #expect(code { try secrets.get("site.acc1.password") } == .policyBlocked)
    #expect(code { try secrets.store("site.acc1.password", "{}") } == .policyBlocked)
    #expect(try secrets.list().map(\.name) == ["site.acc1.password"])
  }

  @Test func aCanaryIsInNoErrorAndInNoState() async throws {
    let host = try TestHost()
    let wire = Wire(host.service)
    try await wire.greet()
    let canary = "canary-5f1d"
    var answers = ""
    for (method, params) in [
      ("system.secret_put", ["name": "nonsense", "value": canary]),
      ("system.secret_store", ["name": "connector.a", "value": canary]),
      ("system.secret_put", ["name": "connector.a", "value": canary]),
      ("system.secret_put", ["name": "provider.a", "value": canary]),
      ("system.secret_get", ["name": "provider.b"]),
      ("system.secret_put", ["name": "provider.a", "value": canary, "more": canary]),
    ] {
      let answer = try await wire.call(method, .object(params.mapValues { .string($0) }))
      answers += try String(decoding: JSONEncoder().encode(JSONValue.object(answer)), as: UTF8.self)
    }
    #expect(!answers.contains(canary))
    let stored = String(decoding: try host.storage.load() ?? Data(), as: UTF8.self)
    #expect(!stored.contains(canary))
    await wire.close()
  }
}
