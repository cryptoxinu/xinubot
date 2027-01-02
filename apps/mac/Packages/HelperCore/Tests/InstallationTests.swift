import Darwin.membership
import Foundation
import Installations
import Testing
import XinuProtocol
import XinuSigning

@testable import HelperCore

/// What root leaves on a host for the account that this test runs as, in a folder of its own.
private struct Shared {
  let base: URL
  let paths: HostPaths
  let record: HostedRecord

  init(generation: Int = 1, off: HostedRecord.Off? = nil) throws {
    base = FileManager.default.temporaryDirectory.appending(path: "xinu-\(UUID().uuidString)")
    let root = base.path(percentEncoded: false)
    paths = HostPaths(
      root: "\(root)/host", volumes: "\(root)/home", jobs: "\(root)/jobs", homes: "\(root)/users")
    record = HostedRecord(
      generation: generation, accountUUID: UUID().uuidString, uid: 21_001,
      account: HostedRecord.accountName(generation), volumeUUID: UUID().uuidString,
      dataRoot: "\(root)/home/data", releaseDir: paths.releases(generation), operatorName: "Kim",
      limits: .init(diskGB: 30, peakMB: 3500, runs: 2), nightlyHour: 4, off: off)
  }
  func clean() { try? FileManager.default.removeItem(at: base) }

  func put(_ value: JSONObject, at path: String) throws {
    try RootFile.write(JSONEncoder().encode(JSONValue.object(value)), to: path, mode: 0o644)
  }
  func level(_ level: String, at: Int, restsUntil: Int? = nil) throws {
    var file: JSONObject = ["level": .string(level), "at": .integer(Int64(at))]
    if let restsUntil { file["restsUntil"] = .integer(Int64(restsUntil)) }
    try put(file, at: paths.level(record.generation))
  }
  func status() throws -> SeenStatus? {
    SeenStatus(path: paths.status(record.generation), now: 1_900_000_000_000)
  }
}

private func session(_ host: TestHost) async throws -> HelperSession {
  let session = HelperSession(host.service) { _ in }
  _ = try await session.answer(
    .systemHealth, .object(["schemaVersion": .integer(Int64(protocolVersion))]))
  return session
}

@Suite("installation") struct InstallationTests {
  @Test(
    "registry.absent_marked: without any record it is the operator's own, and nothing is held up")
  func own() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    let host = try TestHost(installation: ThisInstallation(paths: shared.paths))
    let session = try await session(host)
    #expect(try await session.answer(.systemRecord, .object([:])) == .object([:]))
    #expect(
      try await session.answer(.systemLevel, .object([:])) == .object(["level": .string("green")]))
    let free = try await session.answer(.systemHeavyLock, .object(["on": .bool(true)]))
    #expect(free == .object(["state": .string("free")]))
    // On the owner's own Mac the backup key comes from paper alone.
    let key: JSONValue = .object(["name": .string("backup.key"), "value": .string("{}")])
    #expect(await lateCode { try await session.answer(.systemSecretPut, key) } == .policyBlocked)
    #expect(ThisInstallation(paths: shared.paths).rests(now: 0) == nil)
  }

  @Test("hosted.unsupported: the helper says no before it looks at a switch or a permission")
  func refused() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    let host = try TestHost(
      installation: ThisInstallation(shared.record, paths: shared.paths))
    // Every switch is on, and macOS allows everything.
    try host.state.change { $0.switches = Set(Switches.namespaces) }
    let session = try await session(host)
    let refused = HelperMethod.allCases.filter { HostedProfile.refuses($0.rawValue) }
    #expect(refused.count > 40)
    for method in refused {
      #expect(await lateCode { try await session.answer(method, .object([:])) } == .unsupported)
    }
    #expect(host.permissions.prompts.withLock { $0 } == 0)
  }

  @Test(
    "own_record: the daemon learns its limits and the operator's name, and no number of an account")
  func ownRecord() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    let host = try TestHost(
      installation: ThisInstallation(shared.record, paths: shared.paths))
    let answer = try await session(host).answer(.systemRecord, .object([:]))
    let record = answer.fields.object("record")
    #expect(record["operatorName"]?.text == "Kim")
    #expect(Set(record.keys) == ["generation", "operatorName", "limits", "nightlyHour"])
  }

  @Test("place.back: the build that the operator went back to learns it, and no other one does")
  func wentBack() throws {
    let shared = try Shared()
    defer { shared.clean() }
    let one = ThisInstallation(shared.record, paths: shared.paths)
    let folder = shared.paths.releases(1)
    try FileManager.default.createDirectory(atPath: folder, withIntermediateDirectories: true)
    func journal(_ step: String) throws {
      try shared.put(
        [
          "op": .string("1"), "from": .string("1.1.0"), "to": .string("1.0.0"),
          "step": .string(step), "ranBefore": .bool(true), "at": .integer(77),
        ], at: "\(folder)/journal.json")
    }
    #expect(one.seen(version: "1.0.0")?.back == nil)
    try journal("back")
    #expect(one.seen(version: "1.0.0")?.back == HostedBack(from: "1.1.0", at: 77))
    #expect(one.seen(version: "1.1.0")?.back == nil)
    try journal("placed")
    #expect(one.seen(version: "1.0.0")?.back == nil)
  }

  @Test("heavy.lock: one of both holds it, and it is let go of with the channel")
  func heavy() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    try RootFile.write(Data(), to: shared.paths.heavyLock, mode: 0o444)
    let own = ThisInstallation(paths: shared.paths)
    let theirs = ThisInstallation(shared.record, paths: shared.paths)
    #expect(own.heavy(true) == .held && own.heavy(true) == .held)
    #expect(theirs.heavy(true) == .taken)
    #expect(own.heavy(false) == .free && theirs.heavy(true) == .held)
    #expect(own.heavy(true) == .taken)
    theirs.letGo()
    #expect(own.heavy(true) == .held)
  }

  @Test("level: one that is old, damaged or gone is the worst one")
  func level() throws {
    let shared = try Shared()
    defer { shared.clean() }
    let one = ThisInstallation(shared.record, paths: shared.paths)
    let now = 1_800_000_000_000
    #expect(one.level(now) == .red)
    try shared.level("amber", at: now)
    #expect(one.level(now) == .amber && one.level(now + 600_000) == .red)
    #expect(one.rests(now: now) == nil)
    try shared.level("red", at: now, restsUntil: now + 60_000)
    #expect(one.rests(now: now) == .calms && one.rests(now: now + 60_000) == nil)
    let off = try Shared(off: .init(at: 1, why: .operator))
    defer { off.clean() }
    #expect(
      ThisInstallation(off.record, paths: off.paths).rests(now: now) == .stopped(.operator))
  }

  @Test("status: it names a build only when the signature for it was checked here")
  func status() throws {
    let shared = try Shared()
    defer { shared.clean() }
    let one = ThisInstallation(shared.record, paths: shared.paths)
    let now = 1_800_000_000_000
    let (digest, other) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    var here = ThisInstallation.Here(
      state: .starting, version: "1.0.0", daemonKeyHash: String(repeating: "d", count: 43),
      linkId: nil, startedAt: now,
      agreed: .init(version: "1.1.0", digest: digest, commit: String(repeating: "f", count: 40)))
    try one.write(here, at: now)
    #expect(try shared.status()?.state == .starting && shared.status()?.installId == nil)
    var said = InstallationReport(
      installId: UUID().uuidString.lowercased(), daemonKeyHash: "x", fresh: true, actsWritten: 0,
      ready: other)
    one.report(said, at: now)
    here.state = .running
    try one.write(here, at: now + 1)
    let first = try #require(try shared.status())
    #expect(first.ready == nil && first.installId == said.installId && first.fresh)
    // The hash is the one of the key that lies here, whatever the daemon says.
    #expect(first.daemonKeyHash == here.daemonKeyHash)
    said.ready = digest
    said.retire = HostedRetire(choice: .discard)
    one.report(said, at: now)
    try one.write(here, at: now + 2)
    let second = try #require(try shared.status())
    #expect(second.proofAt == now && second.proofCommit == here.agreed?.commit)
    #expect(second.ready == .init(version: "1.1.0", digest: digest))
    #expect(second.state == .retiring && second.retire?.choice == .discard)
    // Once every service was told, that is the last word of one that is being removed.
    said.ended = true
    one.report(said, at: now)
    try one.write(here, at: now + 2)
    #expect(try shared.status()?.state == .stopped)
    said.ended = nil
    one.report(said, at: now)
    try one.write(here, at: now + 2)
    // The same again is written only when it is about to look old.
    try one.write(here, at: now + 3)
    #expect(try shared.status()?.at == now + 2)
    try one.write(here, at: now + 2 + StatusWriter.everyMs)
    #expect(try shared.status()?.at == now + 2 + StatusWriter.everyMs)
  }

  @Test(
    "backup.key: on another person's computer a device of the owner hands it over, and only a whole one"
  )
  func backupKey() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    let host = try TestHost(
      installation: ThisInstallation(shared.record, paths: shared.paths))
    let session = try await session(host)
    let put = { @Sendable (text: String, by: String?) async throws -> JSONValue in
      var params: JSONObject = ["name": .string("backup.key"), "value": .string(text)]
      if let by { params["by"] = .string(by) }
      return try await session.answer(.systemSecretPut, .object(params))
    }
    let bundle = KeyBundle(
      ageIdentity: "AGE-SECRET-KEY-1ABC", macKey: String(repeating: "A", count: 43),
      fingerprint: "age1abc")
    let text = String(decoding: try JSONEncoder().encode(bundle), as: UTF8.self)
    #expect(await lateCode { try await put("{}", nil) } == .invalidArgument)
    // From a device that the owner is still asked about, never.
    #expect(await lateCode { try await put(text, "dev_1") } == .policyBlocked)
    #expect(try host.secrets.backupKey() == nil)
    _ = try await put(text, nil)
    #expect(try host.secrets.backupKey() == bundle)
  }

  @Test("backup.incoming: the key of a copy that comes back lies beside the one in force")
  func incomingKey() async throws {
    let shared = try Shared()
    defer { shared.clean() }
    let host = try TestHost(
      installation: ThisInstallation(shared.record, paths: shared.paths))
    let session = try await session(host)
    func bundle(_ mark: String) -> KeyBundle {
      KeyBundle(
        ageIdentity: "AGE-SECRET-KEY-1\(mark)", macKey: String(repeating: mark, count: 43),
        fingerprint: "age1\(mark)", vaultPoint: "point \(mark)")
    }
    try host.secrets.keepBackupKey(bundle("A"))
    let before = host.vault.items.withLock { $0 }
    let text = String(decoding: try JSONEncoder().encode(bundle("B")), as: UTF8.self)
    let params: JSONObject = ["name": .string("backup.incoming"), "value": .string(text)]
    // A device that the owner is still asked about is told that, and nothing of its key stays.
    let unasked = params.merging(["by": .string("dev_1")]) { $1 }
    let refused = await #expect(throws: HelperFailure.self) {
      try await session.answer(.systemSecretPut, .object(unasked))
    }
    #expect(refused?.code == .conflict)
    #expect(refused?.details?["reason"] == .string("not_yours_yet"))
    #expect(host.vault.items.withLock { $0 } == before)
    _ = try await session.answer(.systemSecretPut, .object(params))
    #expect(try host.secrets.backupKey() == bundle("A"))
    #expect(try host.secrets.incomingKey() == bundle("B"))
    // Closed, nothing of it is left.
    _ = try await session.answer(
      .systemSecretDelete, .object(["name": .string("backup.incoming")]))
    #expect(host.vault.items.withLock { $0 } == before)
    // On a Mac of the owner's no device hands one over.
    #expect(throws: HelperFailure.self) {
      try host.secrets.put("backup.incoming", .string(text))
    }
  }

  @Test("registry.marker_wins: the first start stores the record, and no other will do after it")
  func binding() throws {
    let shared = try Shared()
    defer { shared.clean() }
    let state = try StateBox(storage: MemoryStorage())
    let here = try #require(LocalAccount(getuid()))
    // The account of this test is in no record, so it stands on nothing.
    #expect(
      try !ThisInstallation.find(state: state, volume: nil, paths: shared.paths).isHosted)
    #expect(state.now.binding == nil)
    // It was hosted once: without its record it does not start as the operator's own.
    try state.change { $0.binding = Binding(generation: 1, volumeUUID: UUID().uuidString) }
    #expect(throws: RegistryFault.missing) {
      try ThisInstallation.find(state: state, volume: nil, paths: shared.paths)
    }
    // Nor when root's list alone says that it was made for one.
    let fresh = try StateBox(storage: MemoryStorage())
    try RootFile.write(Data("hosted\t1\n".utf8), to: shared.paths.list(here.name), mode: 0o644)
    #expect(throws: RegistryFault.missing) {
      try ThisInstallation.find(state: fresh, volume: nil, paths: shared.paths)
    }
    #expect(!RegistryFault.missing.sentence.isEmpty)
  }

  @Test("a computer that also carries somebody else says how short it was, and names nobody")
  func notice() throws {
    let shared = try Shared()
    defer { shared.clean() }
    let own = ThisInstallation(paths: shared.paths)
    let now = 1_800_000_000_000
    #expect(own.host(now: now) == nil)
    try shared.put(
      [
        "at": .integer(Int64(now)), "level": .string("green"),
        "shortDays": .array([.string("2027-01-14")]), "guestMayRun": .bool(true),
        "inUse": .bool(false),
      ], at: shared.paths.host)
    let host = try #require(own.host(now: now))
    #expect(host.guestMayRun && !host.inUse)
    // An old word about the other one holds up nothing here.
    #expect(own.host(now: now + 600_000) == nil)
    #expect(ThisInstallation(shared.record, paths: shared.paths).host(now: now) == nil)
    var inputs = HealthInputs()
    inputs.host = host
    let row = try #require(healthRows(inputs).first { $0.component == "installation" })
    #expect(row.weight == .notice && row.sentence.contains("1 day"))
  }
}
