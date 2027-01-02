import Foundation

#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif

/// What the operator typed. Nothing in it can name an installation but by its number in the registry (R-241).
public enum Asked: Sendable, Equatable {
  case add(name: String)
  case invite(Int)
  case list
  case stop(Int)
  case start(Int)
  case limits(Int, diskGB: Int?, peakMB: Int?, runs: Int?)
  case place(Int, build: String)
  case placeBack(Int)
  case remove(Int, discard: Bool)

  public static let usage = """
    usage: xinu-install add --name <what you call yourself>
           xinu-install invite <number>
           xinu-install list
           xinu-install stop <number> | start <number>
           xinu-install limits <number> [--disk-gb <n>] [--peak-mb <n>] [--runs <n>]
           xinu-install place <number> </path/to/Xinu-Host.dmg> | place --back <number>
           xinu-install remove [--discard] <number>
    """

  /// Nil for what is no act of this command.
  public static func read(_ words: [String]) -> Asked? {
    var rest = words.dropFirst()
    func number() -> Int? {
      guard let word = rest.popFirst(), let n = Int(word), n >= 1, word == String(n) else {
        return nil
      }
      return n
    }
    func flag(_ name: String) -> Bool {
      guard rest.first == name else { return false }
      rest.removeFirst()
      return true
    }
    let asked: Asked?
    switch words.first {
    case "add":
      guard flag("--name"), let name = rest.popFirst(), isName(name) else { return nil }
      asked = .add(name: name)
    case "invite": asked = number().map(Asked.invite)
    case "list": asked = .list
    case "stop": asked = number().map(Asked.stop)
    case "start": asked = number().map(Asked.start)
    case "limits":
      guard let n = number() else { return nil }
      var (disk, peak, runs): (Int?, Int?, Int?) = (nil, nil, nil)
      while let word = rest.first {
        rest.removeFirst()
        guard let value = number() else { return nil }
        switch word {
        case "--disk-gb": disk = value
        case "--peak-mb": peak = value
        case "--runs": runs = value
        default: return nil
        }
      }
      guard disk != nil || peak != nil || runs != nil else { return nil }
      asked = .limits(n, diskGB: disk, peakMB: peak, runs: runs)
    case "place":
      if flag("--back") {
        asked = number().map(Asked.placeBack)
      } else {
        guard let n = number(), let build = rest.popFirst(), build.hasPrefix("/") else {
          return nil
        }
        asked = .place(n, build: build)
      }
    case "remove":
      let discard = flag("--discard")
      asked = number().map { .remove($0, discard: discard) }
    default: return nil
    }
    return rest.isEmpty ? asked : nil
  }

  /// It stands in the notice that the other person signs, so it is one line of plain text.
  static func isName(_ name: String) -> Bool {
    let plain = CharacterSet.letters.union(.whitespaces).union(CharacterSet(charactersIn: "-'.’"))
      .union(.decimalDigits)
    return !name.trimmingCharacters(in: .whitespaces).isEmpty && name.count <= 80
      && name.unicodeScalars.allSatisfy { plain.contains($0) && $0 != "\t" }
  }
}

/// The operator's one command (R-249). It opens no connection to a gateway, and prints nothing that an installation wrote but
/// words of a list, times, versions and digests.
public final class Command {
  public struct Talk {
    /// One line for the operator.
    public var say: (String) -> Void
    /// Asks for a line, and gives nil at the end of the input.
    public var ask: (String) -> String?
    public var wait: (_ ms: Int) -> Void
    public init(
      say: @escaping (String) -> Void, ask: @escaping (String) -> String?,
      wait: @escaping (Int) -> Void
    ) {
      self.say = say
      self.ask = ask
      self.wait = wait
    }
  }

  let system: any HostSystem
  let paths: HostPaths
  let registry: Registry
  let log: ActLog
  let talk: Talk
  /// The app that this command lies in: the operator's own copy.
  let ownApp: String
  /// Who called `sudo`. Never the account of an installation.
  let operatorUid: UInt32?

  public init(
    _ system: any HostSystem, _ paths: HostPaths = .standard, ownApp: String, operatorUid: UInt32?,
    talk: Talk
  ) {
    self.system = system
    self.paths = paths
    self.ownApp = ownApp
    self.operatorUid = operatorUid
    self.talk = talk
    registry = Registry(paths)
    log = ActLog(paths)
  }

  /// The exit code: 0 done, 1 not done.
  public func run(_ asked: Asked) -> Int32 {
    do {
      if case .list = asked {
        try list()
        return 0
      }
      let lock = try hostLock()
      defer { close(lock) }
      try reconcile(asked)
      switch asked {
      case .list: break
      case .add(let name): try add(name)
      case .invite(let n): try invite(n)
      case .stop(let n): try stop(n)
      case .start(let n): try start(n)
      case .limits(let n, let disk, let peak, let runs): try limits(n, disk, peak, runs)
      case .place(let n, let build): try place(n, build)
      case .placeBack(let n): try placeBack(n)
      case .remove(let n, let discard): try remove(n, discard: discard)
      }
      return 0
    } catch let fault as ActFault {
      talk.say(fault.description)
    } catch {
      // What the system said may hold a path of an installation.
      talk.say("macOS did not answer. Nothing more was changed. Run this again")
    }
    return 1
  }

  /// One act at a time on the whole host.
  private func hostLock() throws -> Int32 {
    if !FileManager.default.fileExists(atPath: paths.hostLock) {
      try RootFile.write(Data(), to: paths.hostLock, mode: 0o600)
    }
    let file = open(paths.hostLock, O_RDONLY | O_CLOEXEC | O_NOFOLLOW)
    guard file >= 0 else { throw ActFault("\(paths.root) cannot be read. Run this with sudo") }
    guard flock(file, LOCK_EX | LOCK_NB) == 0 else {
      close(file)
      throw ActFault("this runs already, in another window. Nothing was changed")
    }
    return file
  }

  // -- The bindings, read again before each act (R-242)

  /// Takes the install id that a new installation first reported, and one that a restore has changed. Any other change is
  /// another installation in the place of this one.
  private func reconcile(_ asked: Asked) throws {
    for case .hosted(var record) in try registry.entries() {
      guard let reported = status(record)?.installId, reported != record.installId else { continue }
      let isRestored = status(record)?.restoredFrom == record.installId
      guard record.installId == nil || isRestored else { continue }
      record.installId = reported
      try registry.write(record, system)
    }
  }

  func status(_ record: HostedRecord) -> SeenStatus? {
    SeenStatus(path: paths.status(record.generation), now: system.now())
  }
  private func isMismatch(_ record: HostedRecord) -> Bool {
    guard let own = record.installId, let said = status(record)?.installId else { return false }
    return own != said
  }

  struct Bound {
    var record: HostedRecord
    var account: HostAccount
    var volume: HostVolume
  }

  /// The one installation of this number, with its account and its volume as the system has them now. Everything that is not
  /// as the record says stops the act before it does anything.
  func bound(_ generation: Int, mayDiffer: Bool = false) throws -> Bound {
    let record = try self.record(generation)
    if !mayDiffer, isMismatch(record) {
      throw ActFault(
        "identity_mismatch: another installation answers as number \(generation). Only `list` and `stop` work on it"
      )
    }
    let account = try theirs(record)
    let volumes = try system.volumes().filter { same($0.uuid, record.volumeUUID) }
    guard let volume = volumes.first, volumes.count == 1 else {
      throw ActFault("the volume of number \(generation) is not on this Mac. Nothing was changed")
    }
    guard volume.name == HostedRecord.volumeName(generation) else {
      throw ActFault("the volume of number \(generation) has another name now. Nothing was changed")
    }
    return Bound(record: record, account: account, volume: volume)
  }

  func record(_ generation: Int) throws -> HostedRecord {
    let entries = try registry.entries()
    if entries.contains(where: { if case .damaged = $0 { true } else { false } }) {
      throw ActFault("a record in the registry is damaged. Nothing was changed")
    }
    switch entries.first(where: { $0.generation == generation }) {
    case .hosted(let record): return record
    case .removed: throw ActFault("number \(generation) was removed. Numbers are not used twice")
    default: throw ActFault("there is no hosted bot with the number \(generation)")
    }
  }

  /// The account of the record, and never the operator's own or one that administers this Mac.
  func theirs(_ record: HostedRecord) throws -> HostAccount {
    let changed = ActFault(
      "the account of number \(record.generation) is not the one that was made for it. Nothing was changed"
    )
    let same = try system.accounts().filter {
      $0.uid == record.uid || $0.name == record.account
        || self.same($0.uuid, record.accountUUID)
    }
    guard let account = same.first, same.count == 1, account.uid == record.uid,
      account.name == record.account, self.same(account.uuid, record.accountUUID)
    else { throw changed }
    guard account.uid != operatorUid, !account.isAdmin else {
      throw ActFault("that is an account that looks after this Mac. This command never touches it")
    }
    return account
  }

  func same(_ a: String, _ b: String) -> Bool { a.uppercased() == b.uppercased() }

  // -- The log

  /// One line before the act, and the same line completed after it.
  func logged(
    _ kind: ActKind, _ generation: Int, shows: Bool = true, _ work: () throws -> Void
  ) throws {
    // A removal that goes on after its folders are gone does not make them anew.
    let shows = shows && FileManager.default.fileExists(atPath: paths.drop(generation))
    var line = ActLine(
      op: UUID().uuidString.lowercased(), generation: generation, kind: kind,
      askedAt: system.now())
    try log.put(line, shows: shows, system)
    do {
      try work()
    } catch {
      line.failedAt = system.now()
      line.result = "failed"
      try? finish(line, shows)
      throw error
    }
    line.appliedAt = system.now()
    line.result = "done"
    try finish(line, shows)
  }
  private func finish(_ line: ActLine, _ shows: Bool) throws {
    // After a removal there is nobody to tell, and no folder to tell them in.
    let stays = shows && FileManager.default.fileExists(atPath: paths.drop(line.generation))
    try log.put(line, shows: stays, system)
  }

  // -- Acts that change little

  private func stop(_ generation: Int) throws {
    var record = try record(generation)
    _ = try theirs(record)
    try logged(.stop, generation) {
      // First, so that nothing that ends is started again.
      record.off = .init(at: system.now(), why: .operator)
      try registry.write(record, system)
      try WardenRound.stop(record, system, talk.wait)
    }
    talk.say("number \(generation) is stopped")
  }

  private func start(_ generation: Int) throws {
    var bound = try bound(generation)
    try admit(peakMB: bound.record.limits.peakMB, diskGB: 0)
    let wasWarden = bound.record.off?.why == .warden
    try logged(.start, generation) {
      bound.record.off = nil
      try registry.write(bound.record, system)
      if try system.isSignedIn(bound.record.uid) {
        try system.startSession(bound.account, job: Self.signInJob(bound.account))
      }
    }
    if wasWarden {
      talk.say("it had been switched off because it took too much of this Mac three times in a day")
    }
    talk.say(
      try system.isSignedIn(bound.record.uid)
        ? "number \(generation) starts"
        : "number \(generation) may start. Sign in to \(bound.account.name) at this Mac, and then lock the screen"
    )
  }

  static func signInJob(_ account: HostAccount) -> String {
    "\(account.home)/Library/LaunchAgents/local.xinubot.hosted.plist"
  }

  private func limits(_ generation: Int, _ disk: Int?, _ peak: Int?, _ runs: Int?) throws {
    var bound = try bound(generation)
    var new = bound.record.limits
    if let disk, disk != new.diskGB {
      // macOS fixes the limit of a volume when it is made.
      guard disk >= bound.volume.usedGB else {
        throw ActFault("it uses \(bound.volume.usedGB) GB already. Nothing was changed")
      }
      throw ActFault(
        "macOS sets the size of a volume once, when it is made. A larger or smaller one needs a new installation, into which the person restores their copy"
      )
    }
    if let peak { new.peakMB = peak }
    if let runs { new.runs = runs }
    guard (1000...8000).contains(new.peakMB), (1...4).contains(new.runs) else {
      throw ActFault("the memory is from 1000 to 8000 MB, and the runs are from 1 to 4")
    }
    if new.peakMB > bound.record.limits.peakMB { try admit(peakMB: new.peakMB, diskGB: 0) }
    try logged(.limits, generation) {
      bound.record.limits = new
      try registry.write(bound.record, system)
    }
    talk.say(
      "number \(generation): \(new.diskGB) GB of disk, \(new.peakMB) MB of memory, \(new.runs) runs at once"
    )
  }

  private func invite(_ generation: Int) throws {
    let record = try bound(generation).record
    guard let status = status(record), status.isFresh(system.now()), let link = status.linkId,
      let daemon = status.daemonKeyHash
    else {
      throw ActFault(
        "number \(generation) does not run now, so its address is not known. `list` says how it is")
    }
    let invitation = Invitation(
      link: .init(id: link, relays: Invitation.relays(paths)), daemonKeyHash: daemon,
      operatorName: record.operatorName, generation: generation)
    talk.say(try invitation.text())
  }

  // -- Admission (R-246, point 2)

  /// Only a measurement of this host lets one in: its lows over at least a day.
  func admit(peakMB: Int, diskGB: Int) throws {
    let now = system.now()
    let hours = (WardenFile.read(paths)?.hours ?? [])
      .filter { $0.at >= now - Figures.measurementDays * 86_400_000 && $0.at <= now }
    guard hours.count >= Figures.measuredHours else {
      let ready = now + (Figures.measuredHours - hours.count) * 3_600_000
      throw ActFault(
        "measuring, come back after \(Self.time(ready)). This Mac should do its usual work meanwhile"
      )
    }
    let free = hours.map(\.freeMB).min() ?? 0
    let needed = Figures.reserveMB(peakMB: peakMB)
    guard free >= needed else {
      throw ActFault(
        "this Mac had only \(free) MB of memory free at its busiest, and \(needed) MB are needed for both. Nothing was changed"
      )
    }
    // The whole limit counts, not what it takes at first.
    let disk = min(hours.map(\.freeDiskGB).min() ?? 0, try system.room().freeDiskGB)
    guard disk - diskGB >= Figures.startDiskFloorGB else {
      throw ActFault(
        "\(Figures.startDiskFloorGB) GB have to stay free on the disk of this Mac after \(diskGB) GB for the new bot, and it had \(disk) GB at its fullest. Nothing was changed"
      )
    }
  }

  // -- What it prints

  static func time(_ at: Int) -> String {
    let minutes = at / 60_000
    let two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
    return "\(Warden.day(at)) \(two(minutes / 60 % 24)):\(two(minutes % 60)) UTC"
  }

  private func list() throws {
    let now = system.now()
    let warden = WardenFile.read(paths)
    var count = 0
    for entry in try registry.entries() {
      switch entry {
      case .removed: continue
      case .damaged(let n): talk.say("number \(n): its record is damaged")
      case .hosted(let record): try describe(record, warden, now)
      }
      count += 1
    }
    if let begun = try Begun.read(paths) {
      talk.say(
        "number \(begun.generation) was begun and is not finished. `add` finishes it or takes it away"
      )
    } else if count == 0 {
      talk.say("no hosted bot on this Mac")
    }
    if let warden {
      talk.say("this Mac: \(now - warden.at > 120_000 ? "?" : warden.level.rawValue)")
    }
  }

  /// The fields of R-247 and no other. How it is comes from the system first; what the installation wrote is added only
  /// while it is new.
  private func describe(_ record: HostedRecord, _ warden: WardenFile?, _ now: Int) throws {
    let n = record.generation
    let account = try system.account(named: record.account)
    let volume = try system.volumes().first { same($0.uuid, record.volumeUUID) }
    let seen = warden.flatMap { now - $0.at <= 120_000 ? $0.seen(n) : nil }
    let status = status(record).flatMap { $0.isFresh(now) ? $0 : nil }
    let state: String =
      if account == nil || volume == nil {
        "gone"
      } else if isMismatch(record) {
        "identity_mismatch"
      } else if let off = record.off {
        off.why == .warden ? "switched off, as it took too much of this Mac" : "stopped"
      } else if volume?.openAt == nil {
        "locked"
      } else if try !system.isSignedIn(record.uid) {
        "waits for a sign-in"
      } else if seen?.helperAlive == false {
        "does not run"
      } else {
        status?.state?.rawValue ?? "?"
      }
    talk.say("number \(n), account \(record.account): \(state)")
    talk.say(
      "  version \(status?.appVersion ?? "?"), started \(status?.startedAt.map(Self.time) ?? "?")")
    talk.say("  disk \(volume.map { String($0.usedGB) } ?? "?") of \(record.limits.diskGB) GB")
    talk.say(
      "  memory now \(seen.map { String($0.memoryMB) } ?? "?") MB, at its peak \(seen.map { String($0.peakMB) } ?? "?") of \(record.limits.peakMB) MB, stops in the last day \(seen.map { String($0.stops.count) } ?? "?")"
    )
    talk.say("  last copy left this Mac \(status?.carriedAt.map(Self.time) ?? "?")")
    if let ready = status?.ready, ready.version != status?.appVersion, !isMismatch(record) {
      talk.say("  ready for \(ready.version), SHA-256 \(ready.digest)")
    }
    let journal = Journal.read(paths, n)
    if journal?.isBack == true, journal?.isSettled != true {
      talk.say("  a way back was begun and is not finished. Run `place --back \(n)` again")
    } else if let journal, journal.isBack != true,
      journal.step == .placed || (journal.step == .stopped && placed(n) == journal.to)
    {
      if status?.state != .running || status?.appVersion != journal.to
        || (status?.at ?? 0) < journal.at
      {
        talk.say("  a new version was put in place and has not said that it runs")
      }
    }
  }
}
