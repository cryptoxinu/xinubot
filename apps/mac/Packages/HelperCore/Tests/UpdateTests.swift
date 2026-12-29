import CryptoKit
import Foundation
import HelperTestSupport
import Synchronization
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

private final class StubPlacer: Placing {
  let now = Mutex(Placement(.none))
  let staged = Mutex<[Data]>([])
  let fails = Mutex<PlaceFault?>(nil)
  func placement() async throws -> Placement {
    if fails.withLock({ $0 }) == .updaterMissing { throw PlaceFault.updaterMissing }
    return now.withLock { $0 }
  }
  func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    if let why = fails.withLock({ $0 }) { throw why }
    let bytes = try image.readToEnd() ?? Data()
    staged.withLock { $0.append(bytes) }
  }
  func place(_ digest: String) async throws {}
  func back(to version: String) async throws {}
  func again(_ version: String) async throws {}
  func rests(_ version: String) async throws {}
  func alive(_ version: String) async throws {}
  func good(_ version: String) async throws {}
  func failed(_ version: String, _ why: PlaceFault) async throws {}
}

private final class StubLayer: TryLaying {
  let laid = Mutex<[Data]>([])
  func lay(_ release: ReleaseEntry, image: FileHandle) async throws {
    let bytes = try image.readToEnd() ?? Data()
    laid.withLock { $0.append(bytes) }
  }
}

private struct Bench {
  let host: TestHost
  let placer = StubPlacer()
  let layer = StubLayer()
  let desk: UpdateDesk
  let phone = TestDevice("A")
  let folder: URL
  var tryBuild: URL { folder.appending(path: "try") }
  let made = Made()
  final class Made: Sendable {
    let changes = Mutex<[UpdateDesk.Change]>([])
    let startsAtLogin = Mutex(true)
    /// The Mac sleeps for so long while macOS is asked for the login item.
    let sleeps = Mutex(0.0)
  }
  let image = Data("a build".utf8)
  var release: ReleaseEntry

  init(isHosted: Bool = false) throws {
    host = try TestHost()
    folder = FileManager.default.temporaryDirectory.appending(path: "xinu-\(UUID().uuidString)")
    let tryBuild = folder.appending(path: "try")
    try FileManager.default.createDirectory(at: tryBuild, withIntermediateDirectories: true)
    release = ReleaseEntry(
      bundleId: "org.example.host", version: "1.1.0", build: 2,
      commit: String(repeating: "c", count: 40), sha256: sha256Hex(image), size: image.count,
      minMacos: "27.0")
    let made = made
    desk = UpdateDesk(
      .init(
        state: host.state, placer: placer, clock: host.clock, version: "1.0.0",
        bundleId: "org.example.host", repository: "example/xinubot", staging: folder,
        tryBuild: tryBuild, layer: layer,
        startsAtLogin: { [clock = host.clock] in
          clock.advance(made.sleeps.withLock { $0 })
          return made.startsAtLogin.withLock { $0 }
        }, isHosted: isHosted,
        macos: { .init(majorVersion: 27, minorVersion: 1, patchVersion: 0) }))
    desk.changes { change in made.changes.withLock { $0.append(change) } }
    try host.add(phone)
    try image.write(to: folder.appending(path: release.sha256))
  }
  func end() { try? FileManager.default.removeItem(at: folder) }

  func signed(_ body: OwnerBody, by key: P256.Signing.PrivateKey? = nil) throws -> OwnerSigned {
    let text = try canonicalJson(body)
    return OwnerSigned(
      body: text, keyId: phone.approveId, signature: try signature(text, key ?? phone.approve))
  }
  func word(
    _ change: (inout OwnerRelease) -> Void = { _ in }, by key: P256.Signing.PrivateKey? = nil
  ) throws -> OwnerSigned {
    var body = OwnerRelease(
      expiresAt: host.clock.millis() + 60_000, epoch: 7, deviceId: phone.id,
      nonce: UUID().uuidString, version: release.version, commit: release.commit,
      digest: release.sha256)
    change(&body)
    return try signed(.release(body), by: key)
  }
  func backWord(_ version: String, dataFrom: Int? = nil) throws -> OwnerSigned {
    try signed(
      .rollback(
        OwnerRollback(
          expiresAt: host.clock.millis() + 60_000, epoch: 7, deviceId: phone.id,
          nonce: UUID().uuidString, version: version, dataFrom: dataFrom)))
  }

  /// Why it was refused; nil when it was not.
  func order(
    _ authority: OwnerSigned, _ release: ReleaseEntry? = nil, until: Int? = nil
  ) async -> String? {
    await why(
      .systemUpdateOrder,
      UpdateOrderParams(authority: authority, release: release ?? self.release, until: until))
  }
  func ordered() async throws -> String? {
    let said = try await desk.answer(.systemUpdateState, .object([:]))
    return try fromJSON(UpdateSeen.self, said).ordered
  }
  func verify() async -> String? {
    await why(.systemUpdateVerify, UpdateBuildParams(digest: release.sha256))
  }
  func install() async -> String? {
    await why(.systemUpdateInstall, UpdateBuildParams(digest: release.sha256))
  }
  func why(_ method: HelperMethod, _ params: some Encodable) async -> String? {
    do {
      _ = try await desk.answer(method, try jsonValue(params))
      return nil
    } catch {
      return (error as? HelperFailure)?.details?["reason"]?.text ?? "\(error)"
    }
  }
}

@Suite("update") struct UpdateTests {
  /// R-254: on the computer of another person the owner agrees to a build, and somebody else puts it in place.
  @Test("ready.after_signature: only the owner's word for a newer build is kept, and once")
  func anotherPersonsComputerIsAgreedTo() async throws {
    let b = try Bench(isHosted: true)
    defer { b.end() }
    let agree = { @Sendable (word: OwnerSigned) in
      await b.why(.systemUpdateAgree, UpdateAgreeParams(authority: word))
    }
    #expect(await agree(try b.word(by: b.phone.sign)) == "not_signed")
    #expect(await agree(try b.word { $0.version = "1.0.0" }) == "not_newer")
    #expect(b.host.state.now.agreed == nil)
    let word = try b.word()
    #expect(await agree(word) == nil)
    #expect(
      b.host.state.now.agreed
        == .init(version: "1.1.0", digest: b.release.sha256, commit: b.release.commit))
    #expect(await agree(word) == "not_signed")
    // Nothing is put in place from here.
    #expect(await b.order(try b.word()) == "updater_missing")
    #expect(await b.install() == "updater_missing")
    #expect(b.made.changes.withLock { $0.isEmpty })

    let own = try Bench()
    defer { own.end() }
    let there = await own.why(.systemUpdateAgree, UpdateAgreeParams(authority: try own.word()))
    #expect(there != nil && own.host.state.now.agreed == nil)
  }

  @Test func aBuildThatTheOwnerSignedForIsHandedOverAndPlacedOnce() async throws {
    let b = try Bench()
    defer { b.end() }
    #expect(await b.order(try b.word()) == nil)
    #expect(b.placer.staged.withLock { $0.isEmpty })
    #expect(await b.verify() == nil)
    #expect(b.placer.staged.withLock { $0 } == [b.image])
    #expect(await b.install() == nil)
    #expect(b.made.changes.withLock { $0 } == [.place(digest: b.release.sha256)])
    // One word, one install.
    #expect(await b.install() == "not_signed")
    #expect(b.made.changes.withLock { $0.count } == 1)
  }

  /// The daemon has looked at the clock before it asks. The Mac may sleep after that, also in the middle of our answer.
  @Test func afterTheEndOfTheNightNothingBegins() async throws {
    let b = try Bench()
    defer { b.end() }
    let night = { b.host.clock.millis() + 60 * 60 * 1000 }
    let end = night()
    #expect(await b.order(try b.word(), until: end) == nil)
    #expect(await b.verify() == nil)
    #expect(await b.install() == nil)
    #expect(
      b.made.changes.withLock { $0 } == [.place(digest: b.release.sha256, until: end)])

    #expect(await b.order(try b.word(), until: night()) == nil)
    #expect(await b.verify() == nil)
    b.made.sleeps.withLock { $0 = 60 * 60 }
    #expect(await b.install() == "no_quiet")
    #expect(b.made.changes.withLock { $0.count } == 1)
    // That word is spent.
    #expect(await b.install() == "not_signed")
  }

  /// What is signed for tonight waits here, and the daemon asks whether it still counts (R-568).
  @Test func theOrderThatStillCountsIsNamed() async throws {
    let b = try Bench()
    defer { b.end() }
    #expect(try await b.ordered() == nil)
    #expect(await b.order(try b.word()) == nil)
    b.host.clock.advance(23 * 60 * 60)
    #expect(try await b.ordered() == b.release.sha256)
    b.host.clock.advance(60 * 60)
    #expect(try await b.ordered() == nil)
    #expect(await b.order(try b.word({ $0.tonight = true })) == nil)
    #expect(try await b.ordered() == b.release.sha256)
    #expect(await b.verify() == nil)
    #expect(await b.install() == nil)
    #expect(try await b.ordered() == nil)
    #expect(await b.order(try b.word({ $0.tonight = true })) == nil)
    #expect(await b.verify() == nil)
    #expect(await b.why(.systemUpdateForget, JSONValue.object([:])) == nil)
    #expect(try await b.ordered() == nil)
    #expect(await b.install() == "not_signed", "the owner has taken it back")
  }

  /// The word lives for minutes and the download may take hours: what counts then is the digest (R-542).
  @Test func aSlowLineCostsNoWord() async throws {
    let b = try Bench()
    defer { b.end() }
    #expect(await b.order(try b.word()) == nil)
    b.host.clock.advance(10 * 60 * 60)
    #expect(await b.verify() == nil)
    b.host.clock.advance(60 * 60)
    #expect(await b.install() == nil)
    let late = try b.word({ $0.expiresAt = b.host.clock.millis() })
    #expect(await b.order(late) == "signature_late")
  }

  /// `update.signed_only`, as the helper sees it: the daemon may say what it likes.
  @Test func withoutTheOwnersWordForThisVeryBuildNothingIsStaged() async throws {
    let b = try Bench()
    defer { b.end() }
    let used = try b.word()
    #expect(await b.order(used) == nil)
    #expect(await b.verify() == nil)
    b.placer.staged.withLock { $0 = [] }
    var words: [OwnerSigned] = [
      used, try b.word(by: b.phone.sign), try b.word({ $0.version = "1.2.0" }),
      try b.word({ $0.commit = String(repeating: "d", count: 40) }),
      try b.word({ $0.digest = String(repeating: "d", count: 64) }), try b.word({ $0.epoch = 6 }),
      try b.word({ $0.deviceId = "dev_other" }),
      try b.backWord("1.1.0"),
    ]
    var other = try b.word()
    other.body += " "
    words.append(other)
    for (n, word) in words.enumerated() {
      #expect(await b.order(word) == "not_signed", "word \(n)")
      #expect(await b.verify() == "not_signed", "word \(n)")
    }
    var chat = b.release
    chat.bundleId = "org.example.client"
    #expect(await b.order(try b.word(), chat) == "not_signed")
    try b.host.service.enrolment.deviceRevoked(b.phone.id, keyIds: [])
    #expect(await b.order(try b.word()) == "not_signed")
    #expect(await b.verify() == "not_signed")
    #expect(b.placer.staged.withLock { $0.isEmpty })
    #expect(await b.install() == "not_signed")
    #expect(b.made.changes.withLock { $0.isEmpty })
  }

  @Test func anOlderBuildAnotherMacosAndAFileThatIsNoneAreRefused() async throws {
    var b = try Bench()
    defer { b.end() }
    for (version, macos, reason) in [
      ("1.0.0", "27.0", "not_newer"), ("0.9.0", "27.0", "not_newer"), ("1.1", "27.2", "macos_old"),
      ("1.1", "x", "macos_old"), ("1.1-beta", "27.0", "not_newer"),
    ] {
      (b.release.version, b.release.minMacos) = (version, macos)
      #expect(await b.order(try b.word()) == reason, "\(version) \(macos)")
    }
    (b.release.version, b.release.minMacos) = ("1.1", "27.1")
    b.release.sha256 = "../\(b.release.sha256)"
    // No signed body holds such a digest.
    #expect(await b.order(try b.word()) == "not_signed")
    b.release.sha256 = String(repeating: "e", count: 64)
    #expect(await b.order(try b.word()) == nil)
    #expect(await b.verify() == "wrong_digest")
    try FileManager.default.createSymbolicLink(
      at: b.folder.appending(path: b.release.sha256), withDestinationURL: b.folder)
    #expect(await b.verify() == "wrong_digest")
    #expect(b.placer.staged.withLock { $0.isEmpty })
  }

  /// Rule 48 of L95: it is laid without a signature, and that is no way to install it.
  @Test func aBuildThatIsOnlyTriedIsLaidWithoutASignatureAndNeverPlaced() async throws {
    var b = try Bench()
    defer { b.end() }
    let lay = { (b: Bench) in
      await b.why(.systemUpdateLay, UpdateLayParams(release: b.release))
    }
    // The image for an update is not the one of a try-out.
    #expect(await lay(b) == "wrong_digest")
    try b.image.write(to: b.tryBuild.appending(path: b.release.sha256))
    #expect(await lay(b) == nil)
    #expect(b.layer.laid.withLock { $0 } == [b.image])
    #expect(b.placer.staged.withLock { $0.isEmpty })
    #expect(try await b.ordered() == nil)
    #expect(await b.verify() == "not_signed")
    #expect(await b.install() == "not_signed")
    #expect(b.made.changes.withLock { $0.isEmpty })

    let good = b.release
    for (change, reason) in [
      ({ $0.version = "1.0.0" }, "not_newer"), ({ $0.minMacos = "27.2" }, "macos_old"),
      ({ $0.bundleId = "org.example.other" }, "wrong_digest"),
      ({ $0.sha256 = "../\($0.sha256)" }, "wrong_digest"),
    ] as [((inout ReleaseEntry) -> Void, String)] {
      b.release = good
      change(&b.release)
      #expect(await lay(b) == reason)
    }
    #expect(b.layer.laid.withLock { $0.count } == 1)
  }

  @Test func whatTheProgramOfRootSaysIsToldAndAMacWithoutItLosesNoWord() async throws {
    let b = try Bench()
    defer { b.end() }
    let word = try b.word()
    b.placer.fails.withLock { $0 = .updaterMissing }
    #expect(await b.order(word) == "updater_missing")
    let none = try await b.desk.answer(.systemUpdateState, .object([:])).fields
    #expect(none["updater"] == .bool(false))
    #expect(none["repository"]?.text == "example/xinubot")
    b.placer.fails.withLock { $0 = nil }
    #expect(await b.order(word) == nil)
    b.placer.fails.withLock { $0 = .badSignature }
    #expect(await b.verify() == "bad_signature")
    #expect(await b.install() == "not_signed")
    b.placer.now.withLock {
      $0 = .init(
        .back, from: "1.0.0", to: "1.1.0", reason: .notGood, previous: "0.9.0", updater: "7")
    }
    let seen = try fromJSON(
      UpdateSeen.self, try await b.desk.answer(.systemUpdateState, .object([:])))
    #expect(
      seen
        == .init(
          state: .back, updater: true, updaterVersion: "7", repository: "example/xinubot",
          from: "1.0.0",
          to: "1.1.0", reason: "not_good", previous: "0.9.0"))
  }

  @Test func aSignedWayBackLeadsToTheBuildThatIsKeptAndOnlyThere() async throws {
    let b = try Bench()
    defer { b.end() }
    #expect(
      await b.why(.systemUpdateBack, UpdateBackParams(authority: try b.backWord("0.9.0")))
        == "no_previous")
    b.placer.now.withLock { $0 = .init(.good, from: "0.9.0", to: "1.0.0", previous: "0.9.0") }
    #expect(
      await b.why(.systemUpdateBack, UpdateBackParams(authority: try b.word())) == "not_signed")
    #expect(
      await b.why(.systemUpdateBack, UpdateBackParams(authority: try b.backWord("0.9.0"))) == nil)
    #expect(b.made.changes.withLock { $0 } == [.back(version: "0.9.0")])
    #expect(b.host.state.now.returnsUntil == nil)
  }

  @Test func theNewerBuildThatIsStillKeptIsTriedAgainWithoutASignature() async throws {
    let b = try Bench()
    defer { b.end() }
    let again = { await b.why(.systemUpdateAgain, JSONValue.object([:])) }
    #expect(await again() == "no_previous")
    b.placer.now.withLock {
      $0 = .init(.returned, from: "1.0.0", to: "1.1.0", awaits: "1.0.0", again: "1.1.0")
    }
    let seen = try await b.desk.answer(.systemUpdateState, .object([:])).fields
    #expect(seen["again"]?.text == "1.1.0")
    b.made.startsAtLogin.withLock { $0 = false }
    #expect(await again() == "no_login_item")
    b.made.startsAtLogin.withLock { $0 = true }
    #expect(await again() == nil)
    #expect(b.made.changes.withLock { $0 } == [.again(version: "1.1.0")])
  }

  /// The build went back by itself; the data goes the same way, under a new epoch.
  @Test func afterAWayBackToEarlierDataOneHigherEpochCounts() async throws {
    let b = try Bench()
    defer { b.end() }
    b.host.service.noteEpoch(9)
    #expect(b.host.state.now.epoch == 7)
    #expect(
      await b.why(
        .systemUpdateBack, UpdateBackParams(authority: try b.backWord("1.0.0", dataFrom: 5))) == nil
    )
    #expect(b.made.changes.withLock { $0.isEmpty })
    b.host.service.noteEpoch(7)
    b.host.service.noteEpoch(6)
    #expect(b.host.state.now.epoch == 7)
    b.host.service.noteEpoch(8)
    #expect(b.host.state.now.epoch == 8)
    #expect(!b.host.service.isEpochForeign)
    b.host.service.noteEpoch(9)
    #expect(b.host.state.now.epoch == 8)
    #expect(b.host.service.isEpochForeign)
    // It does not stand open for ever.
    b.host.service.noteEpoch(8)
    var word = try b.backWord("1.0.0", dataFrom: 5)
    word = try b.signed(
      .rollback(
        OwnerRollback(
          expiresAt: b.host.clock.millis() + 60_000, epoch: 8, deviceId: b.phone.id, nonce: "n",
          version: "1.0.0", dataFrom: 5)))
    #expect(await b.why(.systemUpdateBack, UpdateBackParams(authority: word)) == nil)
    b.host.clock.advance(24 * 60 * 60 + 1)
    b.host.service.noteEpoch(9)
    #expect(b.host.state.now.epoch == 8)
  }

  @Test(arguments: [
    ("1.2", "1.10", true), ("1.2.0", "1.2", false), ("2", "1.9.9.9", false),
    ("0.0.0", "0.0.1", true),
  ]) func versionsAreReadAsTheDaemonReadsThem(_ a: String, _ b: String, _ isOlder: Bool) throws {
    let (first, second) = (try #require(ReleaseVersion(a)), try #require(ReleaseVersion(b)))
    #expect((first < second) == isOlder)
    for bad in ["", "1.", "1.2.3.4.5", "v1", "1.2-a", "1234567890", "１"] {
      #expect(ReleaseVersion(bad) == nil)
    }
  }
}

/// `update-parity.json`, which the stand-in of the daemon's tests answers in the same way.
@Suite("fake-parity") struct UpdateParityTests {
  @Test func theListOfWordsGetsTheSameAnswers() async throws {
    let script = try JSONDecoder().decode(
      JSONValue.self, from: repoFile("daemon/test/helper/update-parity.json")
    ).fields
    let codes = script.object("codes")
    let cases = script["cases"]!.items!.map(\.fields)
    #expect(cases.count > 25)
    for c in cases {
      var b = try Bench()
      defer { b.end() }
      var entry = script.object("release")
      entry["sha256"] = .string(b.release.sha256)
      entry["size"] = .integer(Int64(b.release.size))
      b.release = try fromJSON(ReleaseEntry.self, .object(entry))
      b.placer.now.withLock {
        $0 = .init(.good, from: c["previous"]?.text, to: "1.0.0", previous: c["previous"]?.text)
      }
      var last: OwnerSigned?
      for (n, step) in c["steps"]!.items!.map(\.fields).enumerated() {
        let at = "\(c["name"]!.text!), step \(n)"
        let call = step["call"]!.text!
        let method: HelperMethod
        let params: JSONValue
        switch call {
        case "revoke":
          try b.host.service.enrolment.deviceRevoked(b.phone.id, keyIds: [])
          continue
        case "wait":
          guard case .integer(let seconds)? = step["seconds"] else { throw CancellationError() }
          b.host.clock.advance(Double(seconds))
          continue
        case "login":
          b.made.startsAtLogin.withLock { $0 = step["on"] == .bool(true) }
          continue
        case "verify", "install":
          method = call == "verify" ? .systemUpdateVerify : .systemUpdateInstall
          params = .object(["digest": step["digest"] ?? .string(b.release.sha256)])
        default:
          let words = step.object("word")
          let word = try words["again"] == nil ? word(words, for: call, b) : #require(last)
          last = word
          if call == "back" {
            method = .systemUpdateBack
            params = try jsonValue(UpdateBackParams(authority: word))
          } else {
            method = .systemUpdateOrder
            let laid = entry.merging(step.object("release")) { $1 }
            var order: [String: JSONValue] = [
              "authority": try jsonValue(word), "release": .object(laid),
            ]
            if case .integer(let seconds)? = step["night"] {
              order["until"] = .integer(Int64(b.host.clock.millis()) + seconds * 1000)
            }
            params = .object(order)
          }
        }
        do {
          _ = try await b.desk.answer(method, params)
          #expect(step["reason"] == .null, "\(at)")
        } catch let failure as HelperFailure {
          let reason = failure.details?["reason"]
          #expect(reason == step["reason"], "\(at)")
          #expect(codes[reason?.text ?? ""]?.text == failure.code.rawValue, "\(at)")
        }
      }
    }
  }

  private func word(_ w: [String: JSONValue], for call: String, _ b: Bench) throws -> OwnerSigned {
    let kind = w["kind"]?.text ?? (call == "back" ? "rollback" : "release")
    let lasts = if case .integer(let n)? = w["lasts"] { Int(n) } else { 60_000 }
    var body: [String: JSONValue] = [
      "v": .integer(1), "kind": .string(kind), "epoch": .integer(7),
      "deviceId": .string(b.phone.id), "nonce": .string(UUID().uuidString),
      "expiresAt": .integer(Int64(b.host.clock.millis() + lasts)),
      "version": .string(kind == "release" ? b.release.version : "0.9.0"),
    ]
    if kind == "release" {
      body["commit"] = .string(b.release.commit)
      body["digest"] = .string(b.release.sha256)
    }
    let text = try canonicalJson(JSONValue.object(body.merging(w.object("change")) { $1 }))
    let key = w["key"] == nil ? b.phone.approve : b.phone.sign
    return OwnerSigned(
      body: w["spaced"] == nil ? text : text + " ", keyId: b.phone.approveId,
      signature: try signature(text, key))
  }
}
