import Foundation
import HelperCore
import XinuProtocol

/// Changes which build of Xinu Host lies in its place, and goes back by itself when the new one is not called good.
///
/// It runs as root, for one installation. It takes nothing on trust: a build is put in place only when the signature, the
/// notary and the version say so, also when the one who asks is Xinu Host itself. What it does is written down first, so
/// that a Mac which goes off at any moment has one whole build in the place of the app.
///
/// One loop does everything that is not asked for: it reads the journal, does what that says comes next, and tries again
/// with a growing pause whatever fails (R-542). So nothing that fails once can leave the Mac without a build that runs.
public actor Placer: Placing {
  /// How long a build that was put in place may be silent, counted while somebody is logged in at the screen (L33, rule 6).
  static let patience: Double = 120
  static let glance: Double = 5
  /// The longest pause before something that failed is tried again.
  static let longestPause: Double = 5 * 60
  /// How long the new build answers alone before the one before is tried again: this, then twice that, up to the longest.
  static let rescueLasts: Double = 10 * 60
  static let longestRescue: Double = 4 * 60 * 60
  /// How long the app may be missing before the kept build comes in its place. Whoever installs one by hand has this time.
  static let goneLasts: Double = 5 * 60
  /// The daemon offers the way back for 7 days. A day more, so that what it offers is always there.
  static let kept = 8 * 24 * 60 * 60 * 1000
  static let floor = 1_000_000_000

  public struct Parts: Sendable {
    public var files: BuildFiles
    public var journal: JournalFile
    public var check: any BuildChecking
    public var starter: any Starting
    public var clock: any HostClock
    /// Of this program, which only an administrator replaces.
    public var version: String
    /// This start of the Mac.
    var boot: @Sendable () -> String = bootSession
    /// For tests, which end it there.
    var reached: @Sendable (String) throws -> Void = { _ in }

    public init(
      files: BuildFiles, journal: JournalFile, check: any BuildChecking, starter: any Starting,
      clock: any HostClock, version: String
    ) {
      self.files = files
      self.journal = journal
      self.check = check
      self.starter = starter
      self.clock = clock
      self.version = version
    }
  }

  private let parts: Parts
  private var isBusy = false
  private var loop: Task<Void, Never>?
  /// What lies in the place of the app has to be started. True: the one that runs is ended first.
  private var starts: Bool?
  /// The build that was started last from here. It is not ended once more because its line is written only later.
  private var started: UInt64?
  /// The start of the Mac in which somebody has quit Xinu Host, until it is there again. Its silence is no fault then.
  private var rested: String?
  private var restedAt: Date?
  /// For how long nothing lies in the place of the app.
  private var gone = 0.0
  /// How long the build in place may still be silent.
  private var left = patience
  /// Why the build in place is given up. It stays until that is written down.
  private var lost: PlaceFault?

  public init(_ parts: Parts) { self.parts = parts }

  // MARK: What Xinu Host asks for

  public func placement() throws -> Placement {
    // A question that was on its way when it said that it ends is not one of the next.
    if restedAt.map({ parts.clock.now().timeIntervalSince($0) > Self.glance }) ?? true { wakes() }
    return try stands()
  }

  private func stands() throws -> Placement {
    var j = try parts.journal.read()
    if parts.files.its(.app) == nil {
      watchTheGap(j)
    } else if j.step == .good, !isBusy, wayBack(j) == nil {
      // Over, or an administrator has installed another build by hand since: that one has no way back here.
      try parts.files.remove(.other)
      j = Journal(.none)
      try parts.journal.write(j)
    }
    let state: Placement.State =
      switch j.step {
      case .none: .none
      case .staged: .staged
      case .placing, .returning, .rescuing: .placing
      case .watching: .watching
      case .good: .good
      case .returned: .returned
      case .rescue: .rescue
      case .back: .back
      }
    let awaits: String? =
      switch j.step {
      case .watching, .rescue: j.to
      case .returned: j.from
      default: nil
      }
    return Placement(
      state, from: j.failed?.from ?? j.from, to: j.failed?.to ?? j.to,
      reason: j.failed?.reason ?? j.reason, previous: isLeavable(j) ? j.from : wayBack(j)?.from,
      awaits: awaits, again: isKept(j) ? j.to : nil,
      updater: parts.version)
  }

  public func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    try await alone {
      var j = try parts.journal.read()
      let (files, check) = (parts.files, parts.check)
      guard let runs = files.version(.app), let its = files.its(.app), files.isOneVolume else {
        throw PlaceFault.notPlaced
      }
      guard let new = ReleaseVersion(release.version),
        ReleaseVersion(runs).map({ $0 < new }) ?? true
      else { throw PlaceFault.notNewer }
      if j.step == .staged {
        j = j.earlier.first ?? Journal(.none)
        try parts.journal.write(j)
      }
      parts.journal.keepSpare()
      do {
        // Room for the copy of the image and for the app in it, which is not packed.
        guard files.freeBytes() ?? .max > release.size * 4 + Self.floor else {
          throw PlaceFault.diskLow
        }
        try files.remove(.staged)
        defer { files.removeImage() }
        try files.copyImage(image, release)
        try reached("copied")
        try await check.image(files.image)
        try await files.unpack()
        try await check.app(files.url(.staged), release, over: files.url(.app))
        try files.settle()
      } catch {
        try? files.remove(.staged)
        throw error as? PlaceFault ?? files.fault(error)
      }
      try reached("unpacked")
      var ready = Journal(
        .staged, from: runs, to: release.version, since: parts.clock.millis())
      (ready.fromMark, ready.toMark) = (its, files.its(.staged))
      ready.digest = release.sha256
      j.failed = nil
      ready.earlier = wayBack(j) == nil ? [] : [j]
      try parts.journal.write(ready)
    }
  }

  public func place(_ digest: String) async throws {
    try await alone {
      var j = try parts.journal.read()
      guard j.step == .staged, j.digest == digest else { throw PlaceFault.notSigned }
      let files = parts.files
      guard let lies = files.its(.app) else {
        watchTheGap(j)
        throw PlaceFault.notPlaced
      }
      guard lies == j.fromMark else {
        try letBe(j, starts: false)
        throw PlaceFault.byHand
      }
      guard files.its(.staged) == j.toMark, files.version(.staged) == j.to else {
        throw PlaceFault.notSigned
      }
      j.step = .placing
      try reached("before_placing")
      try parts.journal.write(j)
      do {
        try reached("placing")
        try files.swap(.app, .staged)
      } catch  where files.its(.app) == j.toMark {
        // Only what comes after the exchange has failed. The new build lies there, and the one before is what was staged.
      } catch {
        // Should that not be written down either, the loop does it.
        defer { goOn(starts: nil) }
        try giveUp(j, .notPlaced)
        throw PlaceFault.notPlaced
      }
      // The new build lies there. What is left of this is done here or by the loop.
      try? reached("swapped")
      _ = try? settle()
    }
    goOn(starts: true)
  }

  public func alive(_ version: String) throws {
    guard try stands().awaits == version, lost == nil else { throw PlaceFault.running }
    left = Self.patience
  }

  public func good(_ version: String) throws {
    var j = try parts.journal.read()
    guard !isBusy, lost == nil else { throw PlaceFault.running }
    switch j.step {
    case .good where j.to == version, .none where j.from == version,
      .back where j.from == version:
      return
    case .watching where j.to == version, .rescue where j.to == version:
      guard parts.files.its(.app) == j.toMark else { throw PlaceFault.byHand }
      (j.step, j.reason, j.falls, j.since) = (.good, nil, 0, parts.clock.millis())
      j.rests = nil
      try parts.journal.write(j)
    case .returned where j.from == version:
      guard parts.files.its(.app) == j.fromMark else { throw PlaceFault.byHand }
      try parts.files.remove(.other)
      try parts.journal.write(
        Journal(
          j.reason == nil ? .none : .back, from: j.from, to: j.to, reason: j.reason,
          since: parts.clock.millis()))
    default: throw PlaceFault.running
    }
    ends()
  }

  public func failed(_ version: String, _ why: PlaceFault) async throws {
    var j = try parts.journal.read()
    guard !isBusy else { throw PlaceFault.running }
    switch j.step {
    case .watching where j.to == version, .returned where j.from == version: break
    case .none, .back, .good, .staged:
      guard let first = wayBack(j), first.to == version else { throw PlaceFault.noPrevious }
      if j.step == .staged { try parts.files.remove(.staged) }
      j = first
      j.failed = nil
    default: throw PlaceFault.running
    }
    lost = why
    defer { goOn(starts: starts) }
    try leave(j, why)
  }

  public func back(to version: String) async throws {
    var j = try parts.journal.read()
    guard !isBusy, lost == nil else { throw PlaceFault.running }
    switch j.step {
    case .watching where j.from == version: break
    case .good, .staged:
      guard let first = wayBack(j), first.from == version else { throw PlaceFault.noPrevious }
      if j.step == .staged { try parts.files.remove(.staged) }
      j = first
    default: throw PlaceFault.noPrevious
    }
    j.failed = nil
    defer { goOn(starts: starts) }
    try leave(j, nil)
  }

  public func again(_ version: String) async throws {
    let j = try parts.journal.read()
    guard !isBusy, lost == nil else { throw PlaceFault.running }
    guard isKept(j), j.to == version, parts.files.its(.app) == j.fromMark else {
      throw PlaceFault.noPrevious
    }
    defer { goOn(starts: starts) }
    try leave(j, nil)
  }

  public func rests(_ version: String) throws {
    // The one that leaves for another build ends in the same way, and is not the one that is awaited.
    guard try stands().awaits == version, lost == nil else { throw PlaceFault.running }
    (rested, restedAt, starts) = (parts.boot(), parts.clock.now(), nil)
    var j = try parts.journal.read()
    j.rests = rested
    try parts.journal.write(j)
  }
  /// It is there again, or macOS starts it at the next login.
  private func wakes() {
    guard rested != nil else { return }
    (rested, restedAt) = (nil, nil)
    left = max(left, Self.patience)
    guard var j = try? parts.journal.read() else { return }
    j.rests = nil
    try? parts.journal.write(j)
  }

  // MARK: What a start finds

  /// `begin`, for a program that runs on: what cannot be read at the first try is read again with a growing pause. It
  /// returns after the first one, so that whoever asks is answered meanwhile. A damaged journal stays as it is.
  public func begins(_ said: @escaping @Sendable (any Error) -> Void) async {
    do { return try await begin() } catch { said(error) }
    let clock = parts.clock
    Task {
      var pause = Self.glance
      while (try? await clock.sleep(seconds: pause)) != nil {
        // It could be read again before this, and what was asked for then has seen to it.
        if loop != nil { return }
        pause = min(pause * 2, Self.longestPause)
        if isBusy { continue }
        do { return try await begin() } catch { said(error) }
      }
    }
  }

  /// Finishes what the last process, or the last boot, left. It throws only when nobody can tell what that was.
  public func begin() async throws {
    var j = try parts.journal.read()
    parts.files.removeImage()
    if !j.step.isOpen {
      if j.step != .staged { try? parts.files.remove(.staged) }
      if parts.files.its(.app) == nil { watchTheGap(j) }
      return
    }
    if let boot = j.rests, !boot.isEmpty, boot == parts.boot() { rested = boot }
    let isHeld = await parts.starter.readiness() == .off || rested != nil
    parts.journal.keepSpare()
    if j.step == .rescue, !isHeld, !isStrange(j) {
      j.step = .returning
      try? parts.journal.write(j)
    }
    _ = try? settle()
    goOn(starts: starts ?? false)
  }

  // MARK: Steps

  /// One change at a time. A second one is told so, and changes nothing.
  private func alone(_ work: () async throws -> Void) async throws {
    guard try !isBusy && !parts.journal.read().step.isOpen else { throw PlaceFault.running }
    isBusy = true
    defer { isBusy = false }
    try await work()
  }

  /// The update whose way back lies ready, if there is one.
  private func wayBack(_ j: Journal) -> Journal? {
    guard let one = j.step == .good ? j : j.step == .staged ? j.earlier.first : nil,
      parts.clock.millis() - one.since < Self.kept, parts.files.its(.app) == one.toMark,
      one.fromMark != nil, parts.files.its(.other) == one.fromMark
    else { return nil }
    return one
  }

  /// While the one before lies there and is awaited, the newer one lies beside it.
  private func isKept(_ j: Journal) -> Bool {
    j.step == .returned && j.toMark != nil && parts.files.its(.other) == j.toMark
  }
  /// While a new build is watched the one before lies beside it, and the owner may sign for it (`back`).
  private func isLeavable(_ j: Journal) -> Bool {
    j.step == .watching && j.fromMark != nil && parts.files.its(.other) == j.fromMark
  }

  /// Somebody else has put a build there. That is theirs to do. Where nothing lies nobody has done so.
  private func isStrange(_ j: Journal) -> Bool {
    guard let its = parts.files.its(.app) else { return false }
    return its != j.fromMark && its != j.toMark
  }

  private func letBe(_ j: Journal, _ why: PlaceFault = .byHand, starts: Bool = true) throws {
    try parts.files.remove(.staged)
    try parts.files.remove(.other)
    try parts.journal.write(
      Journal(.none, from: j.from, to: j.to, reason: why, since: parts.clock.millis()))
    // One that runs already is not ended for this.
    self.starts = starts ? false : nil
    lost = nil
  }

  /// Nothing was put in place. The way back of an earlier update stays.
  private func giveUp(_ j: Journal, _ why: PlaceFault) throws {
    try parts.files.remove(.staged)
    var now = j.earlier.first ?? Journal(.none, since: parts.clock.millis())
    now.failed = .init(from: j.from, to: j.to, reason: why)
    try parts.journal.write(now)
  }

  /// Does what the journal says comes next, as far as that needs nobody else.
  private func settle() throws -> Journal {
    var j = try parts.journal.read()
    let files = parts.files
    if files.its(.app) == nil {
      guard let filled = try fillsTheGap(j) else { return j }
      j = filled
    }
    guard j.step.isOpen else { return j }
    if isStrange(j) {
      try letBe(j)
      return try parts.journal.read()
    }
    switch j.step {
    case .placing:
      guard files.its(.app) == j.toMark else {
        try giveUp(j, .power)
        return try parts.journal.read()
      }
      startsAnew()
      if files.its(.staged) == j.fromMark {
        try files.remove(.other)
        try reached("cleared")
        try files.move(.staged, to: .other)
        try reached("moved")
      }
      (j.step, j.earlier) = (.watching, [])
    case .returning:
      guard try change(to: j.fromMark) else {
        // Nobody can put back what is not there, so what lies there stays.
        try letBe(j, .noPrevious)
        return try parts.journal.read()
      }
      startsAnew()
      try reached("swapped_back")
      j.step = .returned
    case .rescuing:
      j.step = try change(to: j.toMark) ? .rescue : .returned
      j.falls += 1
      // Where only one is left, that one is started once more.
      if j.step == .returned { starts = true } else { startsAnew() }
    default: return j
    }
    left = j.step == .rescue ? Self.rescue(after: j.falls) : Self.patience
    j.since = parts.clock.millis()
    try parts.journal.write(j)
    if j.step == .watching { try reached("watching") }
    return j
  }
  /// Whatever becomes of its line: what has just come to its place runs.
  private func startsAnew() {
    if started == nil || started != parts.files.its(.app) { starts = true }
  }

  /// False when the build that should lie in the place of the app is nowhere.
  private func change(to mark: UInt64?) throws -> Bool {
    if parts.files.its(.app) == mark { return true }
    guard parts.files.its(.other) == mark else { return false }
    try parts.files.swap(.app, .other)
    return true
  }

  // MARK: The app is missing

  /// Somebody took the app away, and no other one lies there. Nothing that is kept is deleted for that.
  private func watchTheGap(_ j: Journal) {
    if loop == nil, [.good, .staged].contains(j.step) { goOn(starts: nil) }
  }
  /// Puts the kept build where nothing has lain for some minutes. Nil: not yet, or none is kept.
  private func fillsTheGap(_ given: Journal) throws -> Journal? {
    let files = parts.files
    guard gone >= Self.goneLasts, given.step.isOpen || [.good, .staged].contains(given.step) else {
      return nil
    }
    let isReady = given.step == .staged
    guard var j = isReady ? given.earlier.first : given else { return nil }
    let places: [BuildFiles.Place] = given.step == .placing ? [.other, .staged] : [.other]
    guard
      let from = places.first(where: { [j.fromMark, j.toMark].contains(files.its($0) ?? 0) }),
      let mark = files.its(from)
    else { return nil }
    if isReady { try files.remove(.staged) }
    (j.step, j.reason) = (mark == j.fromMark ? .returning : .rescuing, .gone)
    (j.failed, j.rests) = (nil, nil)
    try parts.journal.write(j)
    // Should an app lie there after all, this fails, and the next look sees whose it is.
    try files.fill(from: from)
    return j
  }
  static func rescue(after falls: Int) -> Double {
    min(rescueLasts * Double(1 << min(max(falls - 1, 0), 10)), longestRescue)
  }

  /// Gives up the build in place for the other one. `why` nil: the owner has signed for it.
  private func leave(_ given: Journal, _ why: PlaceFault?) throws {
    var j = given
    if isStrange(j) {
      try letBe(j)
      return
    }
    if j.step == .returned {
      j.step = .rescuing
    } else {
      (j.step, j.reason) = (.returning, why ?? (j.step == .rescue ? j.reason : nil))
    }
    j.rests = nil
    try reached("before_returning")
    try parts.journal.write(j)
    (lost, rested, restedAt) = (nil, nil, nil)
    try reached("returning")
    _ = try settle()
  }

  // MARK: The loop

  private func ends() {
    loop?.cancel()
    (loop, starts, lost, rested, restedAt) = (nil, nil, nil, nil, nil)
  }
  private func goOn(starts: Bool?) {
    self.starts = starts
    loop?.cancel()
    let clock = parts.clock
    loop = Task {
      var pause = Self.glance
      while !Task.isCancelled {
        do {
          guard try await self.turn() else { return self.isOver() }
          pause = Self.glance
        } catch {
          pause = min(pause * 2, Self.longestPause)
        }
        guard (try? await clock.sleep(seconds: pause)) != nil else { return }
      }
    }
  }

  /// Not of one that another has replaced.
  private func isOver() { if !Task.isCancelled { loop = nil } }

  /// One look every few seconds. False when nothing is left to do or to wait for.
  private func turn() async throws -> Bool {
    if left <= 0, lost == nil { lost = .notGood }
    let (j, problem) = next()
    let readiness = await parts.starter.readiness()
    if Task.isCancelled { return false }
    if readiness == .nobody { wakes() }
    let isGone = parts.files.its(.app) == nil
    // Somebody has ended it on purpose. Until they start it again nothing is opened here, and no time counts.
    let isHeld = readiness == .off || rested != nil
    if isHeld { starts = nil }
    gone = isGone && !isHeld ? gone + Self.glance : 0
    if let ends = starts, !isGone, readiness != .nobody {
      let its = parts.files.its(.app)
      let isStarted = await parts.starter.start(ends: ends)
      // Meanwhile another one may have become the one to start.
      if Task.isCancelled { return false }
      if isStarted { (starts, started) = (nil, its) }
    }
    // Only now: what lies there is started also when its line cannot be written yet (UP-15).
    if let problem { throw problem }
    guard let j, j.step.isOpen else {
      return starts != nil || isGone && [.good, .staged].contains(j?.step)
    }
    // Without a login at the screen nothing of it can run, so that time does not count against it.
    if readiness != .nobody, !isHeld, !isGone { left -= Self.glance }
    return true
  }
  /// What the journal says comes next, as far as it could be done.
  private func next() -> (Journal?, (any Error)?) {
    do {
      if let lost {
        let j = try parts.journal.read()
        if [.watching, .returned, .rescue].contains(j.step) { try leave(j, lost) }
        self.lost = nil
      }
      return (try settle(), nil)
    } catch { return (nil, error) }
  }

  private func reached(_ step: String) throws { try parts.reached(step) }
}

/// Nobody is answered before it was tried to settle what the last start left.
public struct AfterStart: Placing {
  private let begun: Task<Void, Never>
  private let placer: any Placing
  public init(_ begun: Task<Void, Never>, _ placer: any Placing) {
    self.begun = begun
    self.placer = placer
  }
  private func ready() async -> any Placing {
    await begun.value
    return placer
  }
  public func placement() async throws -> Placement { try await ready().placement() }
  public func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    try await ready().stage(release, image: image)
  }
  public func place(_ digest: String) async throws { try await ready().place(digest) }
  public func back(to version: String) async throws { try await ready().back(to: version) }
  public func again(_ version: String) async throws { try await ready().again(version) }
  public func rests(_ version: String) async throws { try await ready().rests(version) }
  public func alive(_ version: String) async throws { try await ready().alive(version) }
  public func good(_ version: String) async throws { try await ready().good(version) }
  public func failed(_ version: String, _ why: PlaceFault) async throws {
    try await ready().failed(version, why)
  }
}
