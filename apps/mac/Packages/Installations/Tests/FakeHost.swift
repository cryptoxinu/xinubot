import Foundation

@testable import Installations

/// A Mac in memory, with an owner who is its administrator, their own Xinu Bot, and a neighbour of theirs. It writes down
/// each act that would change it.
final class FakeHost: HostSystem {
  struct Broken: Error {}
  let base: URL
  let paths: HostPaths
  var clock = 1_800_000_000_000
  var all: [HostAccount] = [
    .init(name: "owner", uid: 501, uuid: UUID().uuidString, home: "/x/owner", isAdmin: true),
    .init(
      name: "xinubot", uid: 21_000, uuid: UUID().uuidString, home: "/x/xinubot", isAdmin: false),
  ]
  var disks: [HostVolume] = [
    .init(name: "XinuBot-xinubot", uuid: UUID().uuidString, usedGB: 12, openAt: "/own/data")
  ]
  var signedIn: Set<UInt32> = [501, 21_000]
  var running: [UInt32: [HostProcess]] = [
    501: [.init(pid: 10, memoryMB: 900, cpuMs: 0)],
    21_000: [.init(pid: 20, memoryMB: 300, cpuMs: 0, isOfInstallation: true, isHelper: true)],
  ]
  var nowRoom = HostRoom(freeMB: 12_000, swappedOutMB: 0, freeDiskGB: 400)
  var homes: [UInt32: Int] = [:]
  var builds: [String: InstallationStatus.Ready] = [:]
  /// The first call of this name fails.
  var fails: String?
  /// The first call of this name does its work, and fails then.
  var failsAfter: String?
  /// The power goes at this call, right after its work where it makes something. Nothing answers from then on.
  var cutAt: String?
  var isCut = false
  /// Whose app has its job in a session: launchd starts it again each time that it was ended by somebody.
  private var jobs: Set<UInt32> = []
  /// The version of each app that was started, by launchd too.
  private(set) var launched: [String] = []
  private var lastPid: Int32 = 1000
  var rootsApp = true
  private(set) var did: [String] = []
  /// Runs when an app is started for an account.
  var onStart: (HostAccount) -> Void = { _ in }
  var isStubborn = false
  /// macOS starts services of its own again for an account whose programs are ended.
  var restartsServices = false

  init() throws {
    base = FileManager.default.temporaryDirectory.appendingPathComponent(
      "xinu-host-\(UUID().uuidString)")
    let root = base.path
    paths = HostPaths(
      root: "\(root)/host", volumes: "\(root)/home", jobs: "\(root)/jobs", homes: "\(root)/users")
    for one in [paths.root, paths.volumes, paths.jobs, paths.homes] {
      try FileManager.default.createDirectory(atPath: one, withIntermediateDirectories: true)
    }
    // The operator's own, as `home-setup.sh` leaves it.
    try FileManager.default.createDirectory(
      atPath: paths.home(ofVolume: "xinubot"), withIntermediateDirectories: true)
    try Data("uid\t21000\n".utf8).write(to: URL(fileURLWithPath: paths.list("xinubot")))
    builds[ownApp] = .init(version: "1.0.0", digest: String(repeating: "a", count: 64))
  }
  func clean() { try? FileManager.default.removeItem(at: base) }

  let ownApp = "/Applications/Xinu Host.app"
  private func answers() throws { if isCut { throw Broken() } }
  private func doing(_ name: String, _ what: String) throws {
    try answers()
    if cutAt == name, !["makeAccount", "makeVolume"].contains(name) {
      isCut = true
      throw Broken()
    }
    if fails == name {
      fails = nil
      throw ActFault("macOS said no to \(name)")
    }
    did.append("\(name) \(what)")
  }
  private func made(_ name: String) throws {
    if cutAt == name {
      isCut = true
      throw Broken()
    }
    if failsAfter == name {
      failsAfter = nil
      throw ActFault("\(name) was not as it should be")
    }
  }

  // What launchd and the app do by themselves.

  private func rests(_ uid: UInt32) -> Bool {
    let mine = ((try? Registry(paths).entries()) ?? []).compactMap { entry -> HostedRecord? in
      if case .hosted(let one) = entry, one.uid == uid { one } else { nil }
    }
    guard let record = mine.first else { return true }
    let reader = LevelReader(paths, generation: record.generation)
    return record.off != nil || reader.restsUntil(now: clock) != nil
  }
  private func launch(_ uid: UInt32) {
    let to = try? FileManager.default.destinationOfSymbolicLink(
      atPath: "\(paths.releases(1))/current")
    launched.append(to ?? "?")
    lastPid += 1
    running[uid, default: []].append(
      .init(pid: lastPid, memoryMB: 60, cpuMs: 900, isOfInstallation: true, isHelper: true))
    wake(uid)
  }
  /// The app looks again and again whether it still rests, and starts its daemon when it does not.
  private func wake(_ uid: UInt32) {
    let all = running[uid] ?? []
    guard jobs.contains(uid), all.contains(where: \.isHelper), !rests(uid),
      !all.contains(where: { $0.isOfInstallation && !$0.isHelper })
    else { return }
    lastPid += 1
    running[uid]?.append(.init(pid: lastPid, memoryMB: 120, cpuMs: 0, isOfInstallation: true))
  }
  func signsIn(_ uid: UInt32) {
    signedIn.insert(uid)
    jobs.insert(uid)
  }

  func now() -> Int { clock }
  func account(named name: String) throws -> HostAccount? {
    try answers()
    return all.first { $0.name == name }
  }
  func accounts() throws -> [HostAccount] {
    try answers()
    return all
  }
  func account(uid: UInt32) throws -> HostAccount? { all.first { $0.uid == uid } }
  func isOpen(_ volumeUUID: String, at place: String) -> Bool {
    disks.contains { $0.uuid == volumeUUID && $0.openAt == place }
  }
  func makeAccount(named name: String, fullName: String) throws -> HostAccount {
    try doing("makeAccount", name)
    let one = HostAccount(
      name: name, uid: 30_000 + UInt32(all.count), uuid: UUID().uuidString,
      home: "\(paths.homes)/\(name)", isAdmin: false)
    all.append(one)
    try made("makeAccount")
    return one
  }
  func deleteAccount(_ account: HostAccount) throws {
    try doing("deleteAccount", account.name)
    all.removeAll { $0.uid == account.uid }
    running[account.uid] = nil
    signedIn.remove(account.uid)
    jobs.remove(account.uid)
  }
  func volumes() throws -> [HostVolume] {
    try answers()
    return disks
  }
  func makeVolume(named name: String, limitGB: Int, keyFile: String) throws -> HostVolume {
    try doing("makeVolume", "\(name) \(limitGB)")
    guard FileManager.default.fileExists(atPath: keyFile) else { throw Broken() }
    let one = HostVolume(name: name, uuid: UUID().uuidString, usedGB: 0, openAt: nil)
    disks.append(one)
    try made("makeVolume")
    return one
  }
  func makeKey(at path: String) throws {
    try doing("makeKey", "")
    try RootFile.write(Data("secret".utf8), to: path, mode: 0o400)
  }
  func openVolume(_ volume: HostVolume, at place: String, for account: HostAccount, job: String)
    throws
  {
    try doing("openVolume", volume.name)
    let n = disks.firstIndex { $0.uuid == volume.uuid }!
    disks[n].openAt = place
  }
  func deleteVolume(_ volume: HostVolume) throws {
    try doing("deleteVolume", volume.name)
    disks.removeAll { $0.uuid == volume.uuid }
  }
  func endJob(_ label: String) throws { try doing("endJob", label) }
  func startJob(_ path: String, label: String) throws { try doing("startJob", label) }
  func isSignedIn(_ uid: UInt32) throws -> Bool { signedIn.contains(uid) }
  func processes(of uid: UInt32, releases: String, data: String) throws -> [HostProcess] {
    wake(uid)
    return running[uid] ?? []
  }
  func end(_ pids: [Int32], of uid: UInt32, force: Bool) {
    did.append(
      "end \(uid) \(pids.map(String.init).joined(separator: ",")) \(force ? "by force" : "asked")")
    guard force || !isStubborn else { return }
    let hadApp = running[uid]?.contains { $0.isHelper && pids.contains($0.pid) } == true
    running[uid]?.removeAll { pids.contains($0.pid) }
    if running[uid]?.contains(where: \.isSession) != true {
      signedIn.remove(uid)
      jobs.remove(uid)
    }
    if hadApp, jobs.contains(uid) { launch(uid) }
    if restartsServices {
      lastPid += 1
      running[uid, default: []].append(.init(pid: lastPid, memoryMB: 5, cpuMs: 0))
    }
  }
  func startSession(_ account: HostAccount, job: String) throws {
    try doing("startSession", account.name)
    jobs.insert(account.uid)
    if running[account.uid]?.contains(where: \.isHelper) != true { launch(account.uid) }
    onStart(account)
  }
  func endSessionJob(_ account: HostAccount) throws {
    try doing("endSessionJob", account.name)
    jobs.remove(account.uid)
    running[account.uid]?.removeAll(where: \.isHelper)
  }
  func isRootsAlone(app: String) throws -> Bool { rootsApp }
  func room() throws -> HostRoom { nowRoom }
  func homeMB(_ account: HostAccount) throws -> Int { homes[account.uid] ?? 100 }
  var proofRequests = 0
  var proofUnavailable = false
  func confirmPlacement(
    app: String, account: HostAccount, build: InstallationStatus.Ready, commit: String, checked: Int
  ) throws {
    proofRequests += 1
    if proofUnavailable { throw ActFault("waiting for a current proof") }
  }
  func check(build app: String) throws -> InstallationStatus.Ready {
    if let one = builds[app] { return one }
    guard
      let bytes = FileManager.default.contents(atPath: app.hasSuffix(".dmg") ? app : "\(app)/build")
    else {
      throw ActFault("that is no build of Xinu Host that is signed as this one is")
    }
    return try JSONDecoder().decode(InstallationStatus.Ready.self, from: bytes)
  }
  func copy(build app: String, to place: String) throws {
    try doing("copy", app)
    try FileManager.default.createDirectory(atPath: place, withIntermediateDirectories: true)
    try JSONEncoder().encode(check(build: app)).write(to: URL(fileURLWithPath: "\(place)/build"))
  }
  func letRead(_ account: String, _ path: String) throws {
    try doing("letRead", account)
    // As an ACL: it belongs to the file and not to its name.
    if let node = try FileManager.default.attributesOfItem(atPath: path)[.systemFileNumber] as? Int
    {
      opened[node, default: []].insert(account)
    }
  }
  private var opened: [Int: Set<String>] = [:]
  func mayRead(_ account: String, _ path: String) -> Bool {
    let node = try? FileManager.default.attributesOfItem(atPath: path)[.systemFileNumber] as? Int
    return node.flatMap { opened[$0] }?.contains(account) == true
  }
  func give(_ account: HostAccount, folder path: String) throws { try doing("give", account.name) }
  func startAtSignIn(_ account: HostAccount, app: String) throws {
    try doing("startAtSignIn", account.name)
  }
  func forgetTraces(of account: HostAccount) throws { try doing("forgetTraces", account.name) }
}

/// An operator who types these answers, one after the other.
final class Operator {
  let host: FakeHost
  private(set) var said: [String] = []
  var answers: [String] = []
  var waits: (Int) -> Void = { _ in }
  init(_ host: FakeHost) { self.host = host }

  @discardableResult
  func run(_ words: String...) -> Int32 {
    said = []
    guard let asked = Asked.read(words) else { return 64 }
    let command = Command(
      host, host.paths, ownApp: host.ownApp, operatorUid: 501,
      talk: .init(
        say: { self.said.append($0) },
        ask: { _ in self.answers.isEmpty ? nil : self.answers.removeFirst() },
        wait: { ms in
          self.host.clock += ms
          self.waits(ms)
        }))
    return command.run(asked)
  }
  var text: String { said.joined(separator: "\n") }
}

extension FakeHost {
  /// A measurement of a day, as the warden would have left one.
  func measured(freeMB: Int = 11_000, freeDiskGB: Int = 300, hours: Int = 30) throws {
    var file = WardenFile()
    file.at = clock
    file.hours = (0..<hours).map {
      .init(
        at: clock / 3_600_000 * 3_600_000 - $0 * 3_600_000, freeMB: freeMB, freeDiskGB: freeDiskGB)
    }
    try RootFile.write(json(file), to: paths.warden, mode: 0o600)
    try RootFile.write(Data(), to: paths.wardenJob, mode: 0o644)
  }

  func record(_ n: Int) -> HostedRecord? {
    guard case .hosted(let one)? = Registry(paths).entry(n) else { return nil }
    return one
  }

  /// One that was added, is signed in and runs.
  func hosted() throws -> HostedRecord {
    try measured()
    let one = Operator(self)
    guard one.run("add", "--name", "Sam") == 0, let record = record(1) else {
      throw ActFault("not added: \(one.text)")
    }
    signsIn(record.uid)
    running[record.uid] = [
      .init(pid: 100, memoryMB: 50, cpuMs: 0, isSession: true),
      .init(pid: 101, memoryMB: 60, cpuMs: 0, isOfInstallation: true, isHelper: true),
      .init(pid: 102, memoryMB: 120, cpuMs: 0, isOfInstallation: true),
      .init(pid: 103, memoryMB: 30, cpuMs: 0),
    ]
    return record
  }

  func says(_ n: Int, _ change: (inout InstallationStatus) -> Void) throws {
    var status = InstallationStatus(
      at: clock, state: .running, appVersion: "1.0.0",
      installId: "01234567-89ab-4cde-8f01-23456789abcd",
      daemonKeyHash: String(repeating: "d", count: 43), linkId: String(repeating: "e", count: 64),
      startedAt: clock, actsWritten: 0)
    change(&status)
    if status.ready != nil {
      status.proofAt = clock
      status.proofCommit = String(repeating: "a", count: 40)
    }
    try StatusWriter(paths, generation: n).write(status)
  }

  /// Everything of the operator's own, to be the same before and after.
  var own: [String] {
    let files = FileManager.default
    let kept = files.contents(atPath: paths.list("xinubot")).map {
      String(decoding: $0, as: UTF8.self)
    }
    return [
      "\(all.prefix(2))", "\(disks.first!)", kept ?? "gone", "\(running[501]!)",
      "\(running[21_000]!)",
    ]
  }
  /// Whether an act named something of the operator's own.
  var touchedOwn: [String] {
    did.filter {
      $0.hasSuffix(" owner") || $0.hasSuffix(" xinubot") || $0.contains("XinuBot-xinubot")
        || $0.hasPrefix("end 501 ") || $0.hasPrefix("end 21000 ")
        || $0.hasSuffix(".open-volume.xinubot")
    }
  }
}
