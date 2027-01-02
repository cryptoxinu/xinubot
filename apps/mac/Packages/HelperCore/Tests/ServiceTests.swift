import CryptoKit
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

@Suite("link.strangers") struct LinkAdmitTests {
  private let key = String(repeating: "0a", count: 32)

  @Test func theDaemonsListGoesToTheLinkAsItIs() async throws {
    let lists = Mutex<[LinkAdmitParams]>([])
    let host = try TestHost(admit: { list in lists.withLock { $0.append(list) } })
    let wire = Wire(host.service)
    try await wire.greet()
    let list = LinkAdmitParams(
      devices: [key], code: String(repeating: "0b", count: 32),
      gone: [LinkGone(key: String(repeating: "0c", count: 32), word: "word")])
    let answer = try await wire.call("system.link_admit", try jsonValue(list))
    #expect(answer["result"]?.fields["ok"] == .bool(true))
    #expect(lists.withLock { $0 } == [list])
    // What is no list of keys changes nothing.
    for wrong: JSONObject in [
      [:], ["devices": .string(key)], ["devices": .array([.string("short")])],
    ] {
      #expect(errorCode(try await wire.call("system.link_admit", .object(wrong))) != nil)
    }
    #expect(lists.withLock { $0.count } == 1)
    await wire.close()
  }
}

@Suite("house.host") struct HouseHostTests {
  @Test func theDaemonIsToldOfTheNetworkAndTheHouseNeedsNoSwitch() async throws {
    let mark = NetworkMark(mark: String(repeating: "m", count: 43), link: .wifi, since: 5)
    let calls = Mutex<[HelperMethod]>([])
    let now = Mutex(NetworkSeen())
    let host = try TestHost(
      handlers: ["house": Spy { method, _ in calls.withLock { $0.append(method) } }],
      network: { now.withLock { $0 } })
    let wire = Wire(host.service)
    try await wire.greet()
    #expect(try await wire.call("system.network_mark", .object([:]))["result"]?.fields == [:])
    now.withLock { $0 = NetworkSeen(unknown: true) }
    let locked = try await wire.call("system.network_mark", .object([:]))
    let unknown: JSONObject = ["unknown": .bool(true)]
    #expect(locked["result"]?.fields == unknown)
    now.withLock { $0 = NetworkSeen(mark: mark) }
    let answer = try await wire.call("system.network_mark", .object([:]))
    #expect(answer["result"]?.fields == ["mark": try jsonValue(mark)])
    let words: JSONObject = [
      "word": .string(String(repeating: "w", count: 43)), "mark": .string(mark.mark),
    ]
    let word = JSONValue.object(words)
    _ = try await wire.call("house.start", word)
    #expect(calls.withLock { $0 } == [.houseStart])
    // A word of another form never reaches it.
    // Nor does one of an older daemon, which says no mark.
    for wrong in [words.merging(["word": .string("w")]) { $1 }, words.filter { $0.key == "word" }] {
      let answer = try await wire.call("house.start", .object(wrong))
      #expect(errorCode(answer) == "invalid_argument")
    }
    #expect(calls.withLock { $0.count } == 1)
    await wire.close()
  }

  /// The daemon tells "not in this build" from a switch that the owner could turn on, and asks for no switch here.
  @Test func aBuildWithoutTheProgramForOneDeviceSaysSoAndStopsNothing() async throws {
    let host = try TestHost()
    #expect(host.state.now.switches.isEmpty)
    let wire = Wire(host.service)
    try await wire.greet()
    let start: JSONObject = [
      "slot": .number(1), "port": .number(80), "word": .string(String(repeating: "w", count: 43)),
      "mark": .string(String(repeating: "m", count: 43)),
    ]
    #expect(errorCode(try await wire.call("near.start", .object(start))) == "unsupported")
    let stopped = try await wire.call("near.stop", .object(["slot": .number(1)]))
    let ok: JSONObject = ["ok": .bool(true)]
    #expect(stopped["result"]?.fields == ok)
    await wire.close()
  }

  @Test func aProgramForOneDeviceNeedsNoSwitchAndHasAPlaceAndAPort() async throws {
    let calls = Mutex<[HelperMethod]>([])
    let host = try TestHost(
      handlers: ["near": Spy { method, _ in calls.withLock { $0.append(method) } }])
    let wire = Wire(host.service)
    try await wire.greet()
    func start(_ slot: Double, _ port: Double, word: String = String(repeating: "w", count: 43))
      async throws -> String?
    {
      errorCode(
        try await wire.call(
          "near.start",
          .object([
            "slot": .number(slot), "port": .number(port), "word": .string(word),
            "mark": .string(String(repeating: "m", count: 43)),
          ])))
    }
    #expect(try await start(4, 65_535) == nil)
    #expect(errorCode(try await wire.call("near.stop", .object(["slot": .number(1)]))) == nil)
    #expect(calls.withLock { $0 } == [.nearStart, .nearStop])
    let wrong: [(Double, Double)] = [(0, 80), (5, 80), (1.5, 80), (1, 0), (1, 65_536), (1, 80.5)]
    for (slot, port) in wrong {
      #expect(try await start(slot, port) == "invalid_argument", "\(slot) \(port)")
    }
    #expect(try await start(1, 80, word: "w") == "invalid_argument")
    // One of an older daemon names no network.
    let old: JSONObject = [
      "slot": .number(1), "port": .number(80), "word": .string(String(repeating: "w", count: 43)),
    ]
    #expect(errorCode(try await wire.call("near.start", .object(old))) == "invalid_argument")
    #expect(
      errorCode(try await wire.call("near.stop", .object(["slot": .number(5)])))
        == "invalid_argument")
    #expect(calls.withLock { $0.count } == 2)
    await wire.close()
  }
}

@Suite("alarm") struct AlarmTests {
  private final class Post: AlarmSending {
    let sent = Mutex<[AlarmRequest]>([])
    let answers = Mutex<[Int?]>([])
    func send(_ request: AlarmRequest) async -> Int? {
      sent.withLock { $0.append(request) }
      return answers.withLock { $0.isEmpty ? 200 : $0.removeFirst() }
    }
  }
  private let phone = AlarmDevice(token: "0aF1", environment: "production", topic: "com.example.a")

  private func secret(_ key: P256.Signing.PrivateKey) throws -> Data {
    try JSONEncoder().encode([
      "keyId": "ABCDEFGHIJ", "teamId": "ABCDE12345", "key": key.pemRepresentation,
    ])
  }

  @Test func itSaysFixedWordsToTheOwnersPhonesAndProvesWhoAsks() async throws {
    let (host, post) = (try TestHost(), Post())
    let key = P256.Signing.PrivateKey()
    let bell = AlarmBell(
      state: host.state, secrets: host.secrets, clock: host.clock, sender: post)
    // Without a key, or a phone, there is nobody to tell.
    #expect(await !bell.tell(.down))
    try host.vault.write("push.apns", secret(key))
    #expect(await !bell.tell(.down))

    let wire = Wire(host.service)
    try await wire.greet()
    let other = AlarmDevice(token: "0b", environment: "development", topic: "com.example.a")
    let list = AlarmDevicesParams(devices: [phone, other])
    let answer = try await wire.call("system.alarm_devices", try jsonValue(list))
    #expect(answer["result"]?.fields["ok"] == .bool(true))
    await wire.close()

    // One phone that is reached is enough, and it is said once.
    post.answers.withLock { $0 = [410, 200] }
    #expect(await bell.tell(.down))
    #expect(await bell.tell(.down))
    let sent = post.sent.withLock { $0 }
    #expect(
      sent.map(\.url.absoluteString) == [
        "https://api.push.apple.com/3/device/0aF1",
        "https://api.sandbox.push.apple.com/3/device/0b",
      ])
    #expect(sent[0].headers["apns-topic"] == "com.example.a")
    let aps = try JSONDecoder().decode(JSONValue.self, from: sent[0].body).fields.object("aps")
    #expect(
      aps.object("alert")["body"]?.text
        == "Xinu Bot is not running on your Mac. Xinu Host there says why.")
    let bearer = try #require(sent[0].headers["authorization"]).split(separator: " ")
    let parts = bearer[1].split(separator: ".").map(String.init)
    let signature = try P256.Signing.ECDSASignature(
      rawRepresentation: #require(bytes(ofBase64url: parts[2])))
    #expect(
      key.publicKey.isValidSignature(signature, for: Data("\(parts[0]).\(parts[1])".utf8)))

    // A new Xinu Host still knows that it rang.
    let next = AlarmBell(
      state: try StateBox(storage: host.storage), secrets: host.secrets, clock: host.clock,
      sender: post)
    #expect(await next.tell(.back))
    #expect(post.sent.withLock { $0.count } == 4)
    #expect(await next.tell(.back))
    #expect(post.sent.withLock { $0.count } == 4)
  }

  @Test func nothingLeavesAMacThatIsCutOffAndNoTokenLeadsElsewhere() async throws {
    let (host, post) = (try TestHost(), Post())
    try host.vault.write("push.apns", secret(P256.Signing.PrivateKey()))
    let bell = AlarmBell(
      state: host.state, secrets: host.secrets, clock: host.clock, sender: post)
    try host.state.change { ($0.alarmDevices, $0.isolated) = ([phone], true) }
    #expect(await bell.tell(.down))
    #expect(post.sent.withLock { $0.isEmpty })
    try host.state.change { state in
      state.isolated = false
      state.alarmDevices = [
        .init(token: "../../x", environment: "production", topic: "a"),
        .init(token: "0a", environment: "https://example.net", topic: "a"),
        .init(token: "0a", environment: "production", topic: "a\nb: c"),
      ]
    }
    #expect(await !bell.tell(.down))
    #expect(post.sent.withLock { $0.isEmpty })
  }
}

@Suite("mac-facts") struct MacFactsTests {
  @Test func theMemoryOfThisMacIsRead() throws {
    let memory = try #require(ThisMac(dataFolder: .temporaryDirectory).memory())
    #expect(memory.freeBytes > 0 && memory.freeBytes < Int(ProcessInfo.processInfo.physicalMemory))
    #expect([1, 2, 4].contains(memory.pressure))
  }

  @Test func theDiskIsKnownBeforeTheDataFolderIsThere() {
    let missing = URL.temporaryDirectory.appending(path: "\(UUID())/not/yet")
    #expect(ThisMac(dataFolder: missing).freeDiskBytes() > 0)
  }

  /// Asked what it could clear, macOS adds what is only marked as removable, also beyond the limit of a volume. Of a disk
  /// in a file it says 0.
  @Test func onlyWhatIsFreeNowCountsOnTheStartVolumeAndOnOneOfItsOwn() throws {
    let folder = URL.temporaryDirectory.appending(path: "\(UUID())", directoryHint: .isDirectory)
    let volume = folder.appending(path: "volume", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: volume, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let image = folder.appending(path: "disk.dmg").path
    #expect(
      try hdiutil("create", "-size", "20m", "-fs", "APFS", "-volname", "xinu-room", "-quiet", image)
        == 0)
    try #require(
      try hdiutil("attach", image, "-mountpoint", volume.path, "-nobrowse", "-quiet") == 0)
    defer { _ = try? hdiutil("detach", volume.path, "-force", "-quiet") }

    for path in ["/System/Volumes/Data", volume.path] {
      let free = try #require(
        FileManager.default.attributesOfFileSystem(forPath: path)[.systemFreeSize] as? NSNumber)
      let said = ThisMac(dataFolder: URL(filePath: path)).freeDiskBytes()
      // The start volume is written to in between.
      #expect(said > 0 && abs(said - free.intValue) < 1 << 28, "\(path)")
    }
    let room = ThisMac(dataFolder: volume.appending(path: "data")).freeDiskBytes()
    #expect(room > 0 && room < 20 << 20)
  }

  private func hdiutil(_ words: String...) throws -> Int32 {
    let tool = Process()
    tool.executableURL = URL(filePath: "/usr/bin/hdiutil")
    tool.arguments = words
    try tool.run()
    tool.waitUntilExit()
    return tool.terminationStatus
  }

  /// A volume of its own can have a limit, and what it says of itself is then not what others have left.
  @Test func aVolumeOfItsOwnOnTheStartDiskAlsoTellsWhatTheWholeDiskHasFree() throws {
    let outside = { (path: String) in ThisMac(dataFolder: URL(filePath: path)).freeOutsideBytes() }
    #expect(outside("/System/Volumes/Data") == nil)
    #expect(try #require(outside("/System/Volumes/Preboot")) > 0)
    // The size is of the disk that all of them share, and never less than what is free of it.
    let start = ThisMac(dataFolder: URL(filePath: "/System/Volumes/Data"))
    let own = ThisMac(dataFolder: URL(filePath: "/System/Volumes/Preboot"))
    let size = try #require(start.diskBytes())
    #expect(size > start.freeDiskBytes())
    #expect(own.diskBytes() == size)
  }
}

@Suite("link.offered_mac") struct LinkDialTests {
  private let phone = TestDevice("0")
  private let mac = TestDevice("5")
  private let link = OfferedLink(
    id: String(repeating: "0a", count: 32),
    relays: [OfferedRelay(kind: .free, url: "https://relay.example")])
  private let place = LinkPlace(
    id: String(repeating: "0b", count: 32),
    relays: [LinkRelay(kind: .free, url: "https://relay.example")])

  private func params(
    _ id: String, _ host: TestHost, key: P256.Signing.PrivateKey? = nil, link: OfferedLink? = nil
  ) throws -> DeviceEnrolParams {
    let now = host.clock.millis()
    var offer = PairingOffer(
      offerId: id, name: "Mac", kind: .mac, signPub: mac.signPub, link: link ?? self.link,
      hostInstalled: false, issuedAt: now, expiresAt: now + 120_000, proof: "")
    offer.proof = try signature(offerProofText(offer), mac.sign)
    let body = OwnerDevice(
      expiresAt: now + 60_000, epoch: 7, deviceId: phone.id, nonce: "n", offerId: id,
      offerIssuedAt: now, offerExpiresAt: now + 120_000, name: "Mac", deviceKind: .mac,
      signPub: mac.signPub, link: self.link, hostInstalled: false)
    let text = try canonicalJson(body)
    return DeviceEnrolParams(
      deviceId: mac.id, keyId: keyId(of: mac.signPub)!,
      owner: OwnerSigned(
        body: text, keyId: phone.approveId, signature: try signature(text, key ?? phone.approve)),
      offer: offer)
  }

  @Test func onlyTheKeyOfASignedOfferIsDialledAndOnce() async throws {
    let dialled = Mutex<[OfferedLink]>([])
    let place = place
    let host = try TestHost(dial: { to in
      dialled.withLock { $0.append(to) }
      return place
    })
    try host.add(phone)
    let wire = Wire(host.service)
    try await wire.greet()
    // Signed by the key that signs requests, and with another way than the owner signed.
    let elsewhere = OfferedLink(id: String(repeating: "0c", count: 32), relays: [])
    for wrong in [try params("o1", host, key: phone.sign), try params("o1", host, link: elsewhere)]
    {
      #expect(errorCode(try await wire.call("system.link_dial", try jsonValue(wrong))) != nil)
    }
    #expect(dialled.withLock { $0.isEmpty })

    let right = try jsonValue(try params("o1", host))
    let answer = try await wire.call("system.link_dial", right)
    #expect(answer["result"]?.fields == ["link": try jsonValue(place)])
    #expect(dialled.withLock { $0 } == [link])
    #expect(host.state.now.devices[mac.id] == nil, "a call lets nobody in")
    #expect(errorCode(try await wire.call("system.device_enrol", right)) == nil)
    #expect(host.state.now.devices[mac.id]?.revoked == false)
    // Said again, before or after the enrolment, it is no new offer.
    #expect(try await wire.call("system.link_dial", right)["result"]?.fields == [:])
    #expect(dialled.withLock { $0.count } == 1)
    await wire.close()
  }

  @Test func anOfferThatHasRunOutDialsNobody() async throws {
    let host = try TestHost()
    let offer = try params("o1", host).offer
    let now = offer.issuedAt
    let ways = OfferedWays()
    #expect(ways.take(offer, now: now - 1) == nil, "from the future")
    #expect(ways.take(offer, now: offer.expiresAt) == nil)
    #expect(ways.take(offer, now: offer.expiresAt - 1) == link)
    #expect(ways.take(offer, now: offer.expiresAt - 1) == nil)
    var long = offer
    long.offerId = "o2"
    long.expiresAt += 1
    #expect(ways.take(long, now: now) == nil, "longer than any offer lives")
  }

  /// The Mac hears nothing of the failure and shows its next code with the same keys.
  @Test func whoWasNotReachedGetsNoWayAndMayTryAgain() async throws {
    let place = place
    let answers = Mutex(false)
    let host = try TestHost(dial: { _ in answers.withLock { $0 } ? place : nil })
    try host.add(phone)
    let wire = Wire(host.service)
    try await wire.greet()
    let first = try jsonValue(try params("o1", host))
    #expect(try await wire.call("system.link_dial", first)["result"]?.fields == [:])
    #expect(host.state.now.devices[mac.id] == nil)

    answers.withLock { $0 = true }
    let second = try jsonValue(try params("o2", host))
    let reached = try await wire.call("system.link_dial", second)
    #expect(reached["result"]?.fields == ["link": try jsonValue(place)])
    #expect(errorCode(try await wire.call("system.device_enrol", second)) == nil)
    await wire.close()
  }

  @Test func aMacThatAnsweredAndCannotBeToldTheWayHearsWhy() async throws {
    // What the code for a phone would say plays no part in it.
    let host = try TestHost(
      place: { throw HelperFailure(.conflict, "no code now") },
      dial: { _ in throw HelperFailure(.conflict, LinkHealth.noRelay.sentence) })
    try host.add(phone)
    let wire = Wire(host.service)
    try await wire.greet()
    let answer = try await wire.call("system.link_dial", try jsonValue(try params("o1", host)))
    #expect(errorCode(answer) == "conflict")
    #expect(answer.object("error")["message"] == .string(LinkHealth.noRelay.sentence))
    await wire.close()
  }

  @Test func aMacThatWasRemovedIsNotDialled() async throws {
    let dials = Mutex(0)
    let host = try TestHost(dial: { _ in
      dials.withLock { $0 += 1 }
      return nil
    })
    try host.add(phone)
    let wire = Wire(host.service)
    try await wire.greet()
    let before = try jsonValue(try params("o1", host))
    #expect(errorCode(try await wire.call("system.device_enrol", before)) == nil)
    try host.service.enrolment.deviceRevoked(mac.id, keyIds: [])
    for id in ["o1", "o2"] {
      let answer = try await wire.call("system.link_dial", try jsonValue(try params(id, host)))
      #expect(errorCode(answer) == "device_revoked")
    }
    #expect(dials.withLock { $0 } == 0)
    await wire.close()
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

  /// `make-rules-script.ts` makes the script, and the twin in the tests of the daemon goes through it too.
  @Test func rulesAreRememberedAsTheTwinDoes() async throws {
    let script = try JSONDecoder().decode(
      JSONValue.self, from: repoFile("daemon/test/helper/rules.json")
    ).fields
    let cases = script["cases"]!.items!.map(\.fields)
    #expect(cases.count > 15)
    for one in cases {
      let host = try TestHost()
      #expect(script["start"] == .integer(Int64(host.clock.now().millis)))
      func learn(_ key: [String: JSONValue]) throws {
        try host.state.change { state in
          let device = key["deviceId"]!.text!
          state.devices[device] = .init(name: "a", kind: "phone", signPub: key["pub"]!.text!)
          state.keys[key["keyId"]!.text!] = .init(
            deviceId: device, pub: key["pub"]!.text!, state: .active, way: .host)
        }
      }
      try host.state.change { $0.epoch = 7 }
      for key in script["keys"]!.items!.map(\.fields) { try learn(key) }
      #expect(script["epoch"] == .integer(7))
      if let fill = one["fill"]?.fields { try self.fill(host, fill) }
      let wire = Wire(host.service)
      try await wire.greet()
      var passed: Int64 = 0
      for (n, step) in one["steps"]!.items!.map(\.fields).enumerated() {
        let at = Comment(rawValue: "\(one["name"]!.text!), step \(n)")
        if case .integer(let millis)? = step["at"] {
          host.clock.advance(Double(millis - passed) / 1000)
          passed = millis
        }
        if step["learns"] != nil { try learn(script["late"]!.fields) }
        if step["prunes"] != nil {
          try PolicyRules(state: host.state).prune(now: host.clock.now())
        }
        let answer = try await wire.call(step["method"]!.text!, step["params"]!)
        #expect(answer.object("result")["verdict"] == step["verdict"], at)
        let known = try await wire.call("system.policy_known", .object([:]))
        #expect(withoutFill(known["result"]) == step["known"], at)
      }
      await wire.close()
    }
  }

  /// Closes `rules` rules, each naming `names` bodies. Without names they go into the state at once, as each change of it
  /// is stored for itself.
  private func fill(_ host: TestHost, _ fill: [String: JSONValue]) throws {
    guard case .integer(let rules)? = fill["rules"], case .integer(let names)? = fill["names"]
    else {
      Issue.record("a fill without numbers")
      return
    }
    if names == 0 {
      try host.state.change { state in
        for n in 0..<rules {
          state.policyRules?["thing_setting fill.\(n)"] = .init(
            epoch: 7, revision: 0, digest: "", removed: false, closed: .rule)
        }
      }
      return
    }
    for n in 0..<rules {
      let bodies = (0..<names).map { sha256Hex("\(n)-\($0)") }
      let said = try PolicyRules(state: host.state).closed(
        PolicyClosed(
          kind: .thingSetting, key: "fill.\(n)",
          earlier: SignedEarlier(epoch: 7, revision: 0, bodies: bodies)),
        now: host.clock.now())
      #expect(said == .current)
    }
  }
  private func withoutFill(_ known: JSONValue?) -> JSONValue? {
    guard case .object(var fields)? = known, case .array(let rules)? = fields["rules"] else {
      return known
    }
    fields["rules"] = .array(rules.filter { $0.fields["key"]?.text?.hasPrefix("fill.") != true })
    return .object(fields)
  }
}

/// Chance that can be had again: a test that fails names its seed.
private struct Seeded: RandomNumberGenerator {
  var state: UInt64
  mutating func next() -> UInt64 {
    state &+= 0x9E37_79B9_7F4A_7C15
    var x = state
    x = (x ^ (x >> 30)) &* 0xBF58_476D_1CE4_E5B9
    x = (x ^ (x >> 27)) &* 0x94D0_49BB_1331_11EB
    return x ^ (x >> 31)
  }
}
private func isAnswer(_ line: Data) -> Bool {
  guard case .object(let fields)? = try? JSONDecoder().decode(JSONValue.self, from: line) else {
    return false
  }
  return fields["jsonrpc"] == .string("2.0") && fields["method"] == nil
}

@Suite("schema-fuzz") struct SchemaFuzzTests {
  @Test(.timeLimit(.minutes(2))) func hostileLinesReachNoHandler() async throws {
    let reached = Mutex(0)
    let host = try TestHost(handlers: [
      "apple.messages": Spy { _, _ in reached.withLock { $0 += 1 } }
    ])
    try host.state.change { $0.switches = ["apple.messages"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let lines = [
      "", "null", "[]", "{}", "\"a\"", "{", "\u{0}", "é\u{FFFF}",
      #"{"jsonrpc":"2.0","method":"apple.messages.search","params":{"text":"a","limit":1}}"#,
      #"{"jsonrpc":"1.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":1}}"#,
      #"{"jsonrpc":"2.0","id":{},"method":"apple.messages.search","params":{"text":"a","limit":1}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":[]}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":1.5}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":51}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":1e400}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":1,"script":"x"}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search ","params":{"text":"a","limit":1}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"daemon.pause","params":{}}"#,
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","parans":{"text":"a","limit":0}}"#,
      // Without a method it is an answer, and to nothing that was asked: it gets none. Chance makes such lines below.
      #"{"jsonrpc":"2.0","id":1,"méthod":"apple.messages.search","params":{"text":"a","limit":0}}"#,
      #"{"jsonrpc":"2.0","id":1}"#,
      String(repeating: "[", count: 5000),
    ]
    for line in lines { wire.send(line) }
    #expect(lines.filter { isAnswer(Data($0.utf8)) }.count == 2)
    let seed = UInt64.random(in: 0...UInt64.max)
    var random = Seeded(state: seed)
    var refused = lines.count - 2
    let good = Array(
      #"{"jsonrpc":"2.0","id":1,"method":"apple.messages.search","params":{"text":"a","limit":0}}"#
        .utf8)
    for _ in 0..<500 {
      var bytes = good
      for _ in 0..<Int.random(in: 1...6, using: &random) {
        bytes[Int.random(in: 0..<bytes.count, using: &random)] =
          UInt8.random(in: 128...255, using: &random)
      }
      wire.channel.send(Data(bytes))
      if !isAnswer(Data(bytes)) { refused += 1 }
    }
    // Every request gets a refusal, and nothing else gets a word: the next one is the answer to the greeting.
    for n in 0..<refused {
      let answer = try #require(await wire.next(), "\(n) of \(refused), seed \(seed)")
      #expect(answer["error"] != nil, "seed \(seed)")
    }
    #expect(reached.withLock { $0 } == 0)
    try await wire.greet()
    await wire.close()
  }

  @Test("a bot's Mac has no switch here: making it at this Mac is what turns it on")
  func theMachineNeedsNoSwitch() async throws {
    let seen = Mutex<[HelperMethod]>([])
    let host = try TestHost(
      handlers: ["vm": Spy { method, _ in seen.withLock { $0.append(method) } }])
    let wire = Wire(host.service)
    try await wire.greet()
    _ = try await wire.call("vm.status", .object([:]))
    #expect(seen.withLock { $0 } == [.vmStatus])
    let texts = try await wire.call(
      "apple.messages.search", .object(["text": .string("a"), "limit": .integer(1)]))
    #expect(errorCode(texts) == "permission_missing")
    await wire.close()
  }

  @Test func theWorkOnFilesNeedsNoSwitch() async throws {
    let reached = Mutex<[String]>([])
    let host = try TestHost(handlers: [
      "docs": Spy { m, _ in reached.withLock { $0.append(m.rawValue) } }
    ])
    let wire = Wire(host.service)
    try await wire.greet()
    _ = try await wire.call(
      "docs.cancel", .object(["jobId": .string("fjb_01JV0000000000000000000000")]))
    #expect(reached.withLock { $0 } == ["docs.cancel"])
    await wire.close()
  }

  @Test func aScriptInATextStaysText() async throws {
    let seen = Mutex<JSONValue?>(nil)
    let host = try TestHost(
      handlers: ["apple.messages": Spy { _, params in seen.withLock { $0 = params } }])
    try host.state.change { $0.switches = ["apple.messages"] }
    let wire = Wire(host.service)
    try await wire.greet()
    let text = "\"; do shell script \"x\" --\n$(id) `id` \\u0000"
    let asked = JSONValue.object(["text": .string(text), "limit": .integer(1)])
    _ = try await wire.call("apple.messages.search", asked)
    #expect(seen.withLock { $0 } == asked)
    await wire.close()
  }

  @Test func aLineThatIsTooLongEndsTheChannel() async throws {
    let wire = Wire(try TestHost().service)
    wire.channel.send(Data(repeating: 32, count: LineChannel.maxLine + 1))
    #expect(await wire.end.value == .rejected)
  }

  @Test(arguments: [nil, "open", "locked", "missing", "wrong"])
  func healthSaysHowTheVolumeIs(_ state: String?) async throws {
    let host = try TestHost()
    host.mac.dataVolume.withLock { $0 = state.map(DataVolume.State.init(rawValue:)) }
    let answer = try await Wire(host.service).call(
      "system.health", .object(["schemaVersion": .integer(Int64(protocolVersion))]))
    #expect(answer.object("result")["epoch"] != nil)
    #expect(answer.object("result")["volume"]?.text == state)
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
    await until { clock.sleepers == 3 }
    await wire.close()
    await until { ended.withLock { $0 } }
    #expect(host.sleep.held.withLock { $0.isEmpty })
  }

  /// A peer of ours, and the far end of its channel.
  private func pair(_ clock: TestClock = TestClock(), _ handler: @escaping RpcPeer.Handler)
    -> (peer: RpcPeer, far: LineChannel, run: Task<LineChannel.End, Never>)
  {
    var ends: [Int32] = [0, 0]
    precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    let peer = RpcPeer(channel: LineChannel(descriptor: ends[0]), clock: clock, handler: handler)
    return (peer, LineChannel(descriptor: ends[1]), Task { await peer.run() })
  }

  @Test func aWriteWithoutAnAnswerHasAnUnknownOutcome() async throws {
    let clock = TestClock()
    let (peer, far, run) = pair(clock) { _, _ in .null }
    for (method, expected) in [
      (HelperMethod.daemonStatus, ErrorCode.timeout), (.daemonResume, .outcomeUnknown),
    ] {
      async let answer = lateCode { try await peer.ask(method, .object([:])) }
      for await _ in far.lines { break }
      await until { clock.waits(10) }
      clock.advance(10)
      #expect(await answer == expected)
    }
    // An answer of another form, and an end after it was sent.
    async let odd = lateCode { try await peer.ask(.daemonPause, .object([:])) }
    for await _ in far.lines { break }
    far.send(Data(#"{"jsonrpc":"2.0","id":3,"result":{"fine":1}}"#.utf8))
    #expect(await odd == .outcomeUnknown)
    async let cut = lateCode { try await peer.ask(.daemonPause, .object([:])) }
    for await _ in far.lines { break }
    far.close(.exit)
    #expect(await cut == .outcomeUnknown)
    _ = await run.value
    // Never sent, so nothing is unknown.
    #expect(await lateCode { try await peer.ask(.daemonPause, .object([:])) } == .toolFailed)
  }

  @Test func theDaemonsRefusalOfAWriteIsItsOwnAnswer() async throws {
    let (peer, far, _) = pair { _, _ in .null }
    async let answer = lateCode { try await peer.ask(.daemonResume, .object([:])) }
    for await _ in far.lines { break }
    let body = #"{"code":"timeout","message":"m","retryable":true}"#
    far.send(
      Data(#"{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"m","data":\#(body)}}"#.utf8))
    #expect(await answer == .timeout)
    far.close(.exit)
  }

  @Test func onlySoManyRequestsAreOpenAtOnce() async throws {
    let clock = TestClock()
    let (_, far, run) = pair(clock) { _, _ in
      try await clock.sleep(seconds: 5)
      return .object([:])
    }
    let line = #"{"jsonrpc":"2.0","id":1,"method":"system.session_state","params":{}}"#
    for _ in 0...RpcPeer.maxOpen { far.send(Data(line.utf8)) }
    var first: JSONObject?
    for await line in far.lines {
      first = try JSONDecoder().decode(JSONValue.self, from: line).fields
      break
    }
    #expect(errorCode(first ?? [:]) == "conflict")
    await until { clock.sleepers == RpcPeer.maxOpen }
    // Once they are answered there is room again.
    clock.advance(5)
    var answered = 0
    for await _ in far.lines {
      answered += 1
      if answered == RpcPeer.maxOpen { break }
    }
    far.send(Data(line.utf8))
    await until { clock.sleepers == 1 }
    far.close(.exit)
    clock.advance(5)
    _ = await run.value
  }

  /// Without the guard the first write ends the program that runs the tests.
  @Test func aSideThatWasGoneBeforeTheChannelBeganEndsIt() async throws {
    for _ in 0..<50 {
      var ends: [Int32] = [0, 0]
      #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
      close(ends[1])
      let channel = LineChannel(descriptor: ends[0])
      channel.send(Data("late".utf8))
      for await _ in channel.lines {}
      #expect(channel.ended == .exit)
    }
  }

  @Test func aSideThatDoesNotReadEndsTheChannel() async throws {
    var ends: [Int32] = [0, 0]
    #expect(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
    defer { close(ends[1]) }
    let channel = LineChannel(descriptor: ends[0])
    let line = Data(repeating: 97, count: LineChannel.maxLine)
    for _ in 0..<4 { channel.send(line) }
    #expect(channel.ended == nil)
    channel.send(line)
    #expect(channel.ended == .rejected)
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

  /// The daemon has no use for it, so it gets no answer about it.
  @Test func theKeyOfTheLinkIsMadeOnceAndStaysHere() throws {
    let first = try secrets.linkKey()
    #expect(first.count == 32)
    #expect(try Secrets(vault: vault).linkKey() == first)
    #expect(code { try secrets.get("link.host") } == .policyBlocked)
    #expect(code { try secrets.put("link.host", .string("x")) } == .policyBlocked)
    #expect(code { try secrets.store("link.host", "{}") } == .policyBlocked)
    #expect(code { try secrets.delete("link.host") } == .policyBlocked)
    #expect(try secrets.list().isEmpty)
    // Another one in its place would cut every phone off.
    try vault.write("link.host", Data("short".utf8))
    #expect(code { try secrets.linkKey() } == .toolFailed)
    #expect(try vault.read("link.host") == Data("short".utf8))
  }

  /// What opens the bot's own Mac is no name that anybody asks for.
  @Test func thePasswordOfAGuestStaysHere() throws {
    try secrets.keepGuestLogin(of: "work", "x")
    #expect(try vault.read("vm.work.login") == Data("x".utf8))
    #expect(code { try secrets.get("vm.work.login") } == .policyBlocked)
    #expect(code { try secrets.put("vm.work.login", .string("y")) } == .policyBlocked)
    #expect(code { try secrets.delete("vm.work.login") } == .policyBlocked)
    #expect(try secrets.list().isEmpty)
    // Its disk outlives a restore, also one that is given up, so what opens it does too.
    try secrets.copyAside()
    try secrets.forgetHost()
    #expect(try vault.list().map(\.name) == ["vm.work.login"])
    try secrets.bringBack()
    #expect(try vault.read("vm.work.login") == Data("x".utf8))
    try secrets.keepGuestLogin(of: "work", nil)
    #expect(try vault.read("vm.work.login") == nil)
  }

  @Test func beforeTheFirstUnlockThereIsNoBlankKey() {
    vault.isLocked.withLock { $0 = true }
    #expect(code { try secrets.linkKey() } == .hostLocked)
    #expect(code { try secrets.get("daemon.identity") } == .hostLocked)
    #expect(vault.items.withLock { $0.isEmpty })
  }

  @Test(arguments: [
    "", "provider", "provider.", "provider.a.", "provider.a.b.c", "hook.a.b", "provider.a/b",
    "provider.é", "site.a", "other.a",
    "daemon.identity ", "daemon", "state", "provider.-a",
  ])
  func otherNamesDoNotExist(name: String) {
    #expect(code { try secrets.get(name) } == .policyBlocked)
    #expect(code { try secrets.put(name, .string("x")) } == .policyBlocked)
    #expect(code { try secrets.store(name, "{}") } == .policyBlocked)
    #expect(code { try secrets.delete(name) } == .policyBlocked)
  }

  @Test(arguments: ["provider.openai", "provider.openai.acc_1"])
  func theKeyOfAProviderOrOfOneProfileIsSetAndRead(name: String) throws {
    try secrets.put(name, .string("canary"))
    #expect(try secrets.get(name) == "canary")
    try secrets.delete(name)
    #expect(code { try secrets.get(name) } == .notFound)
  }

  @Test func aSignInIsNeitherSetNorReadWithoutASignature() throws {
    for name in ["site.acc1.password", "site.a", "vault.acc1", "vault.acc1.password"] {
      #expect(code { try secrets.put(name, .string("x")) } == .policyBlocked)
      #expect(code { try secrets.store(name, "{}") } == .policyBlocked)
    }
    #expect(vault.items.withLock { $0.isEmpty })
    // As the later operation leaves it.
    try vault.write("site.acc1.password", Data("canary".utf8))
    #expect(code { try secrets.get("site.acc1.password") } == .policyBlocked)
    #expect(code { try secrets.store("site.acc1.password", "{}") } == .policyBlocked)
    #expect(try secrets.list().map(\.name) == ["site.acc1.password"])
  }

  @Test func whatADeviceGivesThatTheOwnerIsAskedAboutWaits() throws {
    let (mac, other) = ("dev_a", "dev_b")
    func entry(_ name: String, _ text: String) -> JSONValue {
      .object(["entry": .string(name), "value": .string(text)])
    }
    try secrets.put("provider.here", .string("the owner's"))
    #expect(code { try secrets.putAside("provider.here", .string("x"), by: mac) } == .conflict)
    #expect(code { try secrets.putAside("site.a.b", .string("x"), by: mac) } == .policyBlocked)
    #expect(code { try secrets.putAside("provider.new", .string(""), by: mac) } == .invalidArgument)
    try secrets.putAside("provider.new", .string("new"), by: mac)
    try secrets.putAside("provider.late", .string("theirs"), by: mac)
    try secrets.putAside("connector.a", entry("client", "c"), by: mac)
    try secrets.putAside("connector.a", entry("secret", "s"), by: mac)
    try secrets.putAside("provider.other", .string("gone"), by: other)
    #expect(try secrets.list().map(\.name) == ["provider.here"])
    #expect(code { try secrets.get("provider.new") } == .notFound)
    #expect(code { try secrets.get("aside.dev_a") } == .policyBlocked)
    // A device cannot fill the Keychain.
    let large = String(repeating: "x", count: Secrets.largest)
    #expect(code { try secrets.putAside("hook.a", .string(large), by: mac) } == .invalidArgument)

    try secrets.dropAside(of: other)
    try secrets.put("provider.late", .string("the owner's"))
    for _ in 0..<2 { try secrets.releaseAside(of: mac) }
    #expect(try secrets.get("provider.here") == "the owner's")
    #expect(try secrets.get("provider.late") == "the owner's")
    #expect(try secrets.get("provider.new") == "new")
    #expect(try secrets.get("connector.a").contains("client"))
    #expect(try secrets.get("connector.a").contains("secret"))
    try secrets.releaseAside(of: other)
    #expect(code { try secrets.get("provider.other") } == .notFound)
    #expect(vault.items.withLock { !$0.keys.contains { $0.hasPrefix("aside.") } })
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
