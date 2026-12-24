import Foundation
import HelperCore
import XinuProtocol

/// Changes which build of Xinu Host lies in its place, and goes back by itself when the new one is not called good.
///
/// It runs as root, for one installation. It takes nothing on trust: a build is put in place only when the signature, the
/// notary and the version say so, also when the one who asks is Xinu Host itself. What it does is written down first, so
/// that a Mac which goes off at any moment has one whole build in the place of the app, and `begin` finishes the rest.
public actor Placer: Placing {
  /// How long a new build has to say that it is good, counted while somebody is logged in at the screen (L33, rule 6).
  static let patience: Double = 120
  static let glance: Double = 5
  /// The daemon offers the way back for 7 days. A day more, so that what it offers is always there.
  static let kept = 8 * 24 * 60 * 60 * 1000
  static let floor = 1_000_000_000

  public struct Parts: Sendable {
    public var files: BuildFiles
    public var journal: JournalFile
    public var check: any BuildChecking
    public var starter: any Starting
    public var clock: any HostClock
    /// For tests, which end it there.
    var reached: @Sendable (String) throws -> Void = { _ in }

    public init(
      files: BuildFiles, journal: JournalFile, check: any BuildChecking, starter: any Starting,
      clock: any HostClock
    ) {
      self.files = files
      self.journal = journal
      self.check = check
      self.starter = starter
      self.clock = clock
    }
  }

  private let parts: Parts
  private var isBusy = false
  private var watching: Task<Void, Never>?

  public init(_ parts: Parts) { self.parts = parts }

  // MARK: What Xinu Host asks for

  public func placement() throws -> Placement {
    var j = try parts.journal.read()
    // Over, or an administrator has installed another build by hand since: that one has no way back here.
    let isOver = parts.clock.millis() - j.since >= Self.kept || parts.files.version(.app) != j.to
    if j.step == .good, isOver, !isBusy {
      try parts.files.remove(.other)
      j = Journal(.none)
      try parts.journal.write(j)
    }
    let previous =
      [.good, .none, .staged, .back].contains(j.step) ? parts.files.version(.other) : nil
    return Placement(j.step.state, from: j.from, to: j.to, reason: j.reason, previous: previous)
  }

  public func stage(_ release: ReleaseEntry, image: FileHandle) async throws {
    try await alone {
      var j = try parts.journal.read()
      guard let runs = parts.files.version(.app) else { throw PlaceFault.notPlaced }
      guard let new = ReleaseVersion(release.version),
        ReleaseVersion(runs).map({ $0 < new }) ?? true
      else { throw PlaceFault.notNewer }
      if j.step == .staged {
        j = Journal(j.kept == nil ? .none : .good, since: j.kept ?? 0)
        try parts.journal.write(j)
      }
      let kept = j.step == .good ? j.since : nil
      let (files, check) = (parts.files, parts.check)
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
      try parts.journal.write(
        Journal(
          .staged, from: runs, to: release.version, digest: release.sha256,
          since: parts.clock.millis(), kept: kept))
    }
  }

  public func place(_ digest: String) async throws {
    try await alone {
      var j = try parts.journal.read()
      guard j.step == .staged, j.digest == digest, let to = j.to,
        parts.files.version(.staged) == to
      else { throw PlaceFault.notSigned }
      j.step = .placing
      try reached("before_placing")
      try parts.journal.write(j)
      try reached("placing")
      do {
        try parts.files.swap(.app, .staged)
      } catch {
        try giveUp(j, .notPlaced)
        throw PlaceFault.notPlaced
      }
      try reached("swapped")
      try finish(j)
    }
    watch(ends: true)
  }

  public func good(_ version: String) throws {
    var j = try parts.journal.read()
    if j.step == .good, j.to == version { return }
    guard j.step == .watching, j.to == version, !isBusy else { throw PlaceFault.running }
    watching?.cancel()
    watching = nil
    (j.step, j.since, j.kept) = (.good, parts.clock.millis(), nil)
    try parts.journal.write(j)
  }

  public func failed(_ version: String, _ why: PlaceFault) async throws {
    let j = try parts.journal.read()
    guard j.step == .watching, j.to == version else { throw PlaceFault.running }
    try await goBack(j, why)
  }

  public func back(to version: String) async throws {
    let j = try parts.journal.read()
    guard [.good, .watching].contains(j.step), j.from == version,
      parts.files.version(.other) == version
    else { throw PlaceFault.noPrevious }
    try await goBack(j, nil)
  }

  // MARK: What a start finds

  /// Finishes what the last process, or the last boot, left.
  public func begin() throws {
    let j = try parts.journal.read()
    let files = parts.files
    let runs = files.version(.app)
    files.removeImage()
    switch j.step {
    case .placing where runs == j.to: try finish(j)
    case .placing: return try giveUp(j, .power)
    case .returning: try finishBack(j)
    case .watching: break
    case .staged: return
    case .none, .good, .back: return try files.remove(.staged)
    }
    watch(ends: false)
  }

  // MARK: Steps

  /// One change at a time. A second one is told so, and changes nothing.
  private func alone(_ work: () async throws -> Void) async throws {
    guard !isBusy, ![.placing, .watching, .returning].contains(try parts.journal.read().step) else {
      throw PlaceFault.running
    }
    isBusy = true
    defer { isBusy = false }
    try await work()
  }

  /// The new build lies in its place, and the one before beside it.
  private func finish(_ given: Journal) throws {
    var j = given
    if parts.files.version(.staged) == j.from {
      try parts.files.remove(.other)
      try reached("cleared")
      try parts.files.move(.staged, to: .other)
      try reached("moved")
    }
    (j.step, j.since, j.kept) = (.watching, parts.clock.millis(), nil)
    try parts.journal.write(j)
    try reached("watching")
  }

  /// Nothing was put in place. The way back of an earlier update stays.
  private func giveUp(_ j: Journal, _ why: PlaceFault) throws {
    try parts.files.remove(.staged)
    try parts.journal.write(
      Journal(
        j.kept == nil ? .none : .good, from: j.from, to: j.to, reason: why,
        since: j.kept ?? parts.clock.millis()))
  }

  private func goBack(_ given: Journal, _ why: PlaceFault?) async throws {
    guard !isBusy else { throw PlaceFault.running }
    isBusy = true
    defer { isBusy = false }
    watching?.cancel()
    watching = nil
    var j = given
    (j.step, j.reason) = (.returning, why)
    try reached("before_returning")
    try parts.journal.write(j)
    try reached("returning")
    try finishBack(j)
    let starter = parts.starter
    let clock = parts.clock
    Task { await Self.start(starter, clock, ends: true) }
  }

  private func finishBack(_ j: Journal) throws {
    let files = parts.files
    if files.version(.app) != j.from {
      guard files.version(.other) == j.from else { throw PlaceFault.noPrevious }
      try files.swap(.app, .other)
      try reached("swapped_back")
    }
    // What lies there now is the build that was left.
    try files.remove(.other)
    try reached("left")
    let ended: Journal.Step = j.reason == nil ? .none : .back
    try parts.journal.write(
      Journal(ended, from: j.from, to: j.to, reason: j.reason, since: parts.clock.millis()))
  }

  /// Starts what lies in the place of the app, and goes back when nobody calls it good. `ends`: the one that runs now is
  /// ended first.
  private func watch(ends: Bool) {
    watching?.cancel()
    let (starter, clock) = (parts.starter, parts.clock)
    watching = Task {
      await Self.start(starter, clock, ends: ends)
      var left = Self.patience
      while left > 0 {
        // Without a login at the screen nothing of it can run, so that time does not count against it.
        let counts = await starter.canStart()
        do { try await clock.sleep(seconds: Self.glance) } catch { return }
        if counts { left -= Self.glance }
      }
      await self.isOver()
    }
  }
  private func isOver() async {
    guard let j = try? parts.journal.read(), j.step == .watching else { return }
    // When this does not work now, the next start of this program tries it again.
    try? await goBack(j, .notGood)
  }

  private static func start(_ starter: any Starting, _ clock: any HostClock, ends: Bool) async {
    while !Task.isCancelled {
      if await starter.canStart(), await starter.start(ends: ends) { return }
      guard (try? await clock.sleep(seconds: glance)) != nil else { return }
    }
  }

  private func reached(_ step: String) throws { try parts.reached(step) }
}

/// Nobody is answered before what the last start left is settled.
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
  public func good(_ version: String) async throws { try await ready().good(version) }
  public func failed(_ version: String, _ why: PlaceFault) async throws {
    try await ready().failed(version, why)
  }
}
