import Foundation

/// `warden.json`: what the operator's command reads about the state of an installation, from the system and never from what
/// the installation says (R-242). No name of a process and no path.
public struct WardenFile: Codable, Sendable, Equatable {
  public struct Hour: Codable, Sendable, Equatable {
    /// The full hour of UTC, as milliseconds.
    public var at: Int
    public var freeMB: Int
    public var freeDiskGB: Int
  }
  public struct Seen: Codable, Sendable, Equatable {
    public var generation: Int
    public var signedIn = false
    public var volumeMounted = false
    public var helperAlive = false
    public var memoryMB = 0
    public var peakMB = 0
    public var stops: [Int] = []
    /// Since when it has been over its budget without a break.
    public var overSince: Int?
    /// It may not start again before this.
    public var restsUntil: Int?
    var cpuMs = 0
    var usedAt: Int?
    init(generation: Int) { self.generation = generation }
  }
  struct Swap: Codable, Sendable, Equatable {
    var at: Int
    var mb: Int
  }
  public var at = 0
  public var level = HostLevel.green
  public var hours: [Hour] = []
  public var installations: [Seen] = []
  var amberSince: Int?
  var redSince: Int?
  var calmSince: Int?
  var swaps: [Swap] = []
  var redDays: [String] = []
  public init() {}

  public func seen(_ generation: Int) -> Seen? {
    installations.first { $0.generation == generation }
  }
  public static func read(_ paths: HostPaths) -> WardenFile? {
    FileManager.default.contents(atPath: paths.warden)
      .flatMap { try? JSONDecoder().decode(WardenFile.self, from: $0) }
  }
}

/// One look at the host.
public struct WardenLook: Sendable {
  public struct Account: Sendable {
    public var record: HostedRecord
    public var signedIn: Bool
    public var volumeMounted: Bool
    public var processes: [HostProcess]
    public var homeMB: Int
    public init(
      record: HostedRecord, signedIn: Bool, volumeMounted: Bool, processes: [HostProcess],
      homeMB: Int
    ) {
      self.record = record
      self.signedIn = signedIn
      self.volumeMounted = volumeMounted
      self.processes = processes
      self.homeMB = homeMB
    }
  }
  public var at: Int
  public var room: HostRoom
  public var accounts: [Account]
  public init(at: Int, room: HostRoom, accounts: [Account]) {
    self.at = at
    self.room = room
    self.accounts = accounts
  }
}

public enum WardenDeed: Sendable, Equatable {
  /// Every process of this account ends: it is asked, and ended three seconds later.
  case stop(generation: Int, uid: UInt32)
  case switchOff(generation: Int)
}

/// The rules of the warden, without anything of the system: what it saw goes in, and what is to be done comes out. It names a
/// process by the number of an account from the registry and by nothing else, so it cannot reach another one's.
public struct Warden: Sendable {
  public private(set) var file: WardenFile
  /// A guest of the operator's needs this much beside the reserve.
  static let guestMB = 8000
  /// More of a core than this, over one step, is somebody at work.
  static let usePerMille = 50

  public init(_ file: WardenFile = WardenFile()) { self.file = file }

  public mutating func look(_ look: WardenLook) -> [WardenDeed] {
    let last = file.at
    file.at = look.at
    measure(look)
    judge(look)
    var deeds: [WardenDeed] = []
    file.installations = look.accounts.map { account in
      var seen =
        file.seen(account.record.generation)
        ?? WardenFile.Seen(generation: account.record.generation)
      deeds += follow(account, &seen, look, since: last)
      return seen
    }
    return deeds
  }

  /// Hourly lows of the last 30 days, which are what admits (R-246, point 2).
  private mutating func measure(_ look: WardenLook) {
    let hour = look.at / 3_600_000 * 3_600_000
    if let n = file.hours.lastIndex(where: { $0.at == hour }) {
      file.hours[n].freeMB = min(file.hours[n].freeMB, look.room.freeMB)
      file.hours[n].freeDiskGB = min(file.hours[n].freeDiskGB, look.room.freeDiskGB)
    } else {
      file.hours.append(
        .init(at: hour, freeMB: look.room.freeMB, freeDiskGB: look.room.freeDiskGB))
    }
    let oldest = look.at - Figures.measurementDays * 86_400_000
    file.hours.removeAll { $0.at < oldest }
  }

  private mutating func judge(_ look: WardenLook) {
    let (now, room) = (look.at, look.room)
    // A Mac that was started anew counts from nothing.
    if let last = file.swaps.last, last.mb > room.swappedOutMB { file.swaps = [] }
    file.swaps.append(.init(at: now, mb: room.swappedOutMB))
    file.swaps.removeAll { $0.at < now - Figures.swapWindowMs }
    let swapped = room.swappedOutMB - (file.swaps.first?.mb ?? room.swappedOutMB)
    file.amberSince = room.freeMB < Figures.amberMB ? file.amberSince ?? now : nil
    file.redSince = room.freeMB < Figures.redMB ? file.redSince ?? now : nil
    let isLong = { (since: Int?) in since.map { now - $0 >= Figures.lowForMs } ?? false }
    let sign: HostLevel =
      isLong(file.redSince) || swapped > Figures.swapMB
      ? .red : isLong(file.amberSince) ? .amber : .green
    if sign >= file.level {
      file.level = sign
      file.calmSince = nil
    } else {
      // Better at once would be better and worse by turns.
      let since = file.calmSince ?? now
      file.calmSince = since
      if now - since >= Figures.calmMs {
        file.level = sign
        file.calmSince = nil
      }
    }
    if file.level == .red {
      let day = Self.day(now)
      if !file.redDays.contains(day) { file.redDays.append(day) }
    }
    let week = Self.day(now - 7 * 86_400_000)
    file.redDays.removeAll { $0 <= week }
  }

  private mutating func follow(
    _ account: WardenLook.Account, _ seen: inout WardenFile.Seen, _ look: WardenLook, since: Int
  ) -> [WardenDeed] {
    let (now, record) = (look.at, account.record)
    seen.signedIn = account.signedIn
    seen.volumeMounted = account.volumeMounted
    seen.helperAlive = account.processes.contains(where: \.isHelper)
    seen.memoryMB = account.processes.reduce(0) { $0 + $1.memoryMB }
    seen.peakMB = max(seen.peakMB, seen.memoryMB)
    seen.stops.removeAll { $0 <= now - Figures.stopWindowMs }
    // The clock was set back: what lies ahead of it now was never.
    if let used = seen.usedAt, used > now { seen.usedAt = nil }
    if let over = seen.overSince, over > now { seen.overSince = nil }
    if let rests = seen.restsUntil, rests > now + Figures.calmMs { seen.restsUntil = nil }
    let cpu = account.processes.filter(\.isOfInstallation).reduce(0) { $0 + $1.cpuMs }
    let took = cpu - seen.cpuMs
    seen.cpuMs = cpu
    if record.off != nil || seen.restsUntil.map({ now < $0 }) == true {
      seen.overSince = nil
      // Nobody is at work in one that rests, and what its app takes to begin and to read that is no use of it.
      seen.usedAt = nil
      // The app itself stays: it starts nothing, and launchd would have it back each time that it was ended.
      let works = account.processes.contains { $0.isOfInstallation && !$0.isHelper }
      return works ? [.stop(generation: record.generation, uid: record.uid)] : []
    }
    seen.restsUntil = nil
    if since > 0, now > since, took * 1000 > (now - since) * Self.usePerMille { seen.usedAt = now }
    let runs = account.processes.contains(where: \.isOfInstallation)
    let isOver =
      seen.memoryMB > record.limits.peakMB || look.room.freeDiskGB < Figures.startDiskFloorGB
      || account.homeMB > Figures.homeLimitMB
    guard isOver, !account.processes.isEmpty else {
      seen.overSince = nil
      return []
    }
    let over = seen.overSince ?? now
    seen.overSince = over
    // The disk gives no second chance, and a home that fills takes the same disk.
    let isDisk = look.room.freeDiskGB < Figures.startDiskFloorGB && runs
    guard isDisk || now - over >= Figures.overForMs else { return [] }
    seen.overSince = nil
    seen.stops.append(now)
    seen.restsUntil = now + Figures.calmMs
    let stop = WardenDeed.stop(generation: record.generation, uid: record.uid)
    return seen.stops.count >= Figures.stopsThatSwitchOff
      ? [stop, .switchOff(generation: record.generation)] : [stop]
  }

  /// What every account of the host may read. It names nobody.
  public func notice(_ look: WardenLook) -> HostNotice {
    let inUse = file.installations.contains { seen in
      seen.usedAt.map { $0 <= look.at && look.at - $0 < Figures.calmMs } ?? false
    }
    // Nothing is kept for one that is switched off: it cannot begin before the operator starts it, which asks for room then.
    let peak = look.accounts.filter { $0.record.off == nil }.map(\.record.limits.peakMB).max()
    let needed = (peak.map(Figures.reserveMB) ?? 0) + Self.guestMB
    return HostNotice(
      at: look.at, level: file.level, shortDays: file.redDays,
      // How much is free says only whether one may begin: one that runs has taken its part already.
      guestMayRun: peak == nil || (!inUse && look.room.freeMB >= needed), inUse: inUse)
  }

  static func day(_ at: Int) -> String {
    let days = at / 86_400_000
    // The civil date of a day number, after Howard Hinnant: no calendar of the system is asked.
    let z = days + 719_468
    let era = z / 146_097
    let doe = z - era * 146_097
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    let mp = (5 * doy + 2) / 153
    let (day, month) = (doy - (153 * mp + 2) / 5 + 1, mp < 10 ? mp + 3 : mp - 9)
    let year = yoe + era * 400 + (month <= 2 ? 1 : 0)
    let two = { (n: Int) in n < 10 ? "0\(n)" : "\(n)" }
    return "\(year)-\(two(month))-\(two(day))"
  }
}

/// The warden at work: it looks, writes and stops, each five seconds (07-contracts, section 14). It opens no socket and reads
/// nothing that an installation wrote.
public struct WardenRound {
  let system: any HostSystem
  let paths: HostPaths
  let registry: Registry
  var warden: Warden
  var written: (level: HostLevel, at: Int)?
  /// What the homes take is counted file by file, so it is asked seldom.
  var homes: [Int: (mb: Int, at: Int)] = [:]
  static let writeMs = 60 * 1000
  static let homeMs = 10 * 60 * 1000

  public init(_ system: any HostSystem, _ paths: HostPaths = .standard) {
    self.system = system
    self.paths = paths
    registry = Registry(paths)
    warden = Warden(WardenFile.read(paths) ?? WardenFile())
  }

  public mutating func step(wait: (Int) -> Void) throws {
    let now = system.now()
    var seen: [WardenLook.Account] = []
    for case .hosted(let record) in try registry.entries() {
      // An account that is another one by now is not ours to stop.
      guard
        let account = try system.account(uid: record.uid),
        account.uuid.uppercased() == record.accountUUID.uppercased(),
        account.name == record.account, !account.isAdmin
      else { continue }
      seen.append(
        .init(
          record: record, signedIn: try system.isSignedIn(record.uid),
          volumeMounted: system.isOpen(record.volumeUUID, at: record.dataRoot),
          processes: try system.processes(
            of: record.uid, releases: record.releaseDir, data: record.dataRoot),
          homeMB: homeMB(account, record.generation, now)))
    }
    let look = WardenLook(at: system.now(), room: try system.room(), accounts: seen)
    let deeds = warden.look(look)
    // Said first: whoever is asked to end learns why.
    try write(look, deeds)
    for deed in deeds { try act(deed, wait) }
  }

  /// One that cannot be counted now keeps what was counted last.
  private mutating func homeMB(_ account: HostAccount, _ generation: Int, _ now: Int) -> Int {
    if let known = homes[generation], now - known.at < Self.homeMs { return known.mb }
    let mb = (try? system.homeMB(account)) ?? homes[generation]?.mb ?? 0
    homes[generation] = (mb, now)
    return mb
  }

  private mutating func write(_ look: WardenLook, _ deeds: [WardenDeed]) throws {
    let level = warden.file.level
    if deeds.isEmpty, let written, written.level == level, look.at - written.at < Self.writeMs {
      return
    }
    written = (level, look.at)
    try RootFile.write(json(warden.file), to: paths.warden, mode: 0o600)
    try RootFile.write(json(warden.notice(look)), to: paths.host, mode: 0o644)
    for account in look.accounts {
      let path = paths.level(account.record.generation)
      let rests = warden.file.seen(account.record.generation)?.restsUntil
      let file = LevelFile(level: level, at: look.at, restsUntil: rests)
      try RootFile.write(json(file), to: path, mode: 0o644)
    }
  }

  private func act(_ deed: WardenDeed, _ wait: (Int) -> Void) throws {
    switch deed {
    case .stop(let generation, let uid):
      guard case .hosted(let record)? = registry.entry(generation), record.uid == uid else {
        return
      }
      try Self.stop(record, system, wait)
    case .switchOff(let generation):
      guard case .hosted(var record)? = registry.entry(generation), record.off == nil else {
        return
      }
      record.off = .init(at: system.now(), why: .warden)
      try registry.write(record, system)
    }
  }

  /// All that this account runs, and not the session that keeps it signed in: asked first, ended three seconds later, and
  /// once more, as what is ended may have begun something in the meantime. macOS starts services of its own for whoever is
  /// signed in, and for a while after, so what counts at the end is that nothing of the installation is left, and at a removal
  /// (`andSession`) no session either. The app that
  /// launchd starts in the place of the ended one reads that it rests, and is left alone.
  static func stop(
    _ record: HostedRecord, _ system: any HostSystem, andSession: Bool = false,
    _ wait: (Int) -> Void
  ) throws {
    let running = {
      try system.processes(of: record.uid, releases: record.releaseDir, data: record.dataRoot)
        .filter { andSession || !$0.isSession }
    }
    let first = try running()
    guard !first.isEmpty else { return }
    let asked = Set(first.map(\.pid))
    let others = {
      try running().filter { andSession || !$0.isHelper || asked.contains($0.pid) }
    }
    let isLeft = {
      try others().contains { $0.isOfInstallation || (andSession && $0.isSession) }
    }
    system.end(first.map(\.pid), of: record.uid, force: false)
    wait(Figures.afterAskingMs)
    for _ in 0..<5 {
      let left = try others()
      if left.isEmpty { return }
      system.end(left.map(\.pid), of: record.uid, force: true)
      wait(500)
      if try !isLeft() { return }
    }
    guard try !isLeft() else {
      throw ActFault("programs of \(record.account) go on running")
    }
  }
}
