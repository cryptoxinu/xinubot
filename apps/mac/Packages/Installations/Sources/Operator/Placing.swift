import Foundation

/// Each installation runs its own copy of the app, from a folder of its own that root owns (R-254). Nothing here names the
/// app of the operator, or of another number.
extension Command {
  static let appName = "Xinu Host.app"
  static let buildNote = "build.json"
  static let healthyWithinMs = 3 * 60 * 1000

  func current(_ generation: Int) -> String { "\(paths.releases(generation))/current" }
  /// The version that `current` names, and nil when it names none.
  func placed(_ generation: Int) -> String? {
    let to = try? FileManager.default.destinationOfSymbolicLink(atPath: current(generation))
    return to.flatMap(SeenStatus.version)
  }

  /// Beside the older ones, whole or not at all, with a note of which build it is: two builds can bear one version.
  func bring(_ build: String, _ made: InstallationStatus.Ready, _ generation: Int) throws {
    let version = made.version
    let folder = "\(paths.releases(generation))/\(version)"
    let files = FileManager.default
    let lies = files.contents(atPath: "\(folder)/\(Self.buildNote)")
      .flatMap { try? JSONDecoder().decode(InstallationStatus.Ready.self, from: $0) }
    if lies == made, (try? system.check(build: "\(folder)/\(Self.appName)"))?.version == version {
      return
    }
    let fresh = "\(paths.releases(generation))/.new-\(version)"
    try? files.removeItem(atPath: fresh)
    try files.createDirectory(
      atPath: fresh, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    // Mount only a private copy of the approved image. The downloaded file could change
    // between hashing it, opening the volume and copying the bundle.
    if build.hasSuffix(".dmg") {
      let staging = "\(fresh)/.input"
      try files.createDirectory(
        atPath: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
      defer { try? files.removeItem(atPath: staging) }
      let image = "\(staging)/host.dmg"
      try files.copyItem(atPath: build, toPath: image)
      guard try files.attributesOfItem(atPath: image)[.type] as? FileAttributeType == .typeRegular,
        try system.check(build: image) == made
      else {
        throw ActFault("The image changed before it could be installed.")
      }
      try system.copy(build: image, to: "\(fresh)/\(Self.appName)")
    } else {
      try system.copy(build: build, to: "\(fresh)/\(Self.appName)")
    }
    // The copy and not what it was made from: that could have been changed in between.
    guard try system.check(build: "\(fresh)/\(Self.appName)").version == version,
      try system.check(build: build) == made
    else {
      try? files.removeItem(atPath: fresh)
      throw ActFault("the build changed while it was copied. Nothing was put in place")
    }
    try RootFile.write(json(made), to: "\(fresh)/\(Self.buildNote)", mode: 0o644)
    try? files.removeItem(atPath: folder)
    try files.moveItem(atPath: fresh, toPath: folder)
  }

  /// In one step, so that a power cut leaves the one or the other.
  func pointCurrent(_ generation: Int, to version: String) throws {
    let fresh = "\(paths.releases(generation))/.current"
    try? FileManager.default.removeItem(atPath: fresh)
    try FileManager.default.createSymbolicLink(atPath: fresh, withDestinationPath: version)
    guard rename(fresh, current(generation)) == 0 else {
      throw ActFault("the new version could not be put in place. The one before is still there")
    }
  }

  func place(_ generation: Int, _ build: String) throws {
    let bound = try bound(generation)
    let made = try system.check(build: build)
    let status = status(bound.record)
    // Without an owner there is nobody whose word it would need, and nothing that could be lost.
    let isEmpty =
      (bound.record.installId == nil && status?.installId == nil)
      || (status?.isFresh(system.now()) == true && status?.fresh == true
        && status?.carriedAt == nil)
    if !isEmpty || status?.ready != nil {
      guard let ready = status?.ready, ready == made else {
        throw ActFault(
          "the person has not agreed to version \(made.version) yet, or their bot has not made its backup for it. Nothing was changed. They see \"A new version is ready\" in the app"
        )
      }
    }
    let from = placed(generation)
    guard from != made.version else { throw ActFault("it has version \(made.version) already") }
    let runs = try system.isSignedIn(bound.record.uid) && bound.record.off == nil
    let asked = system.now()
    try logged(.place, generation) {
      var journal = Journal(
        op: UUID().uuidString.lowercased(), from: from, to: made.version, step: .ready,
        ranBefore: runs, at: system.now())
      try bring(build, made, generation)
      // The pending act reaches this installation alone. Its daemon checks a live proof before
      // reporting ready again. A stopped account uses the verifier in its installed app.
      if !isEmpty || status?.ready != nil {
        try confirmed(bound, made, from: from, since: runs ? asked : nil)
      }
      try journal.write(paths, generation)
      try turn(bound, &journal, to: made.version, step: .placed)
      talk.say(try settle(bound, &journal))
    }
  }

  private func confirmed(
    _ bound: Bound, _ made: InstallationStatus.Ready, from: String?, since: Int?
  )
    throws
  {
    let record = bound.record
    let started = system.now()
    repeat {
      guard let latest = status(record), latest.ready == made,
        let checked = latest.proofAt, checked <= system.now(),
        record.installId == nil || record.installId == latest.installId
      else { break }
      guard let since else {
        guard let from, let commit = latest.proofCommit else { break }
        let app = "\(paths.releases(record.generation))/\(from)/\(Self.appName)"
        try system.confirmPlacement(
          app: app, account: bound.account, build: made, commit: commit, checked: checked)
        return
      }
      if checked >= since, system.now() - checked < 120_000 { return }
      talk.wait(1000)
    } while system.now() - started < 120_000
    throw ActFault(
      "Placement is waiting for confirmation. Check private updates and try again. The earlier version is still in place."
    )
  }

  /// Back to the version before, which nothing does by itself. One that was broken off is finished by the next, and never turned
  /// round.
  func placeBack(_ generation: Int) throws {
    let bound = try bound(generation)
    guard let last = Journal.read(paths, generation), let move = Self.wayBack(last, system.now()),
      FileManager.default.fileExists(
        atPath: "\(paths.releases(generation))/\(move.to)/\(Self.appName)")
    else { throw ActFault("there is no version before this one. Nothing was changed") }
    try logged(.placeBack, generation) {
      var journal = move
      try journal.write(paths, generation)
      try turn(bound, &journal, to: move.to, step: .back)
      var record = try record(generation)
      if journal.ranBefore, let off = record.off, off.at == journal.offAt {
        record.off = nil
        try registry.write(record, system)
      }
      let isSignedIn = try system.isSignedIn(bound.account.uid)
      if record.off == nil, isSignedIn {
        try system.startSession(bound.account, job: Self.signInJob(bound.account))
      }
      journal.isSettled = true
      try journal.write(paths, generation)
      if record.off != nil {
        talk.say("back. It is stopped, and `xinu-install start \(generation)` starts it")
      } else if !isSignedIn {
        talk.say("back. It starts when you sign in to \(bound.account.name) at this Mac")
      } else {
        talk.say("back")
      }
    }
  }

  /// The move from what the last one left. Nil: there is nothing to go back to.
  private static func wayBack(_ last: Journal, _ now: Int) -> Journal? {
    if last.isBack == true { return last.isSettled == true ? nil : last }
    guard let before = last.from, last.step != .back else { return nil }
    var journal = Journal(
      op: UUID().uuidString.lowercased(), from: last.to, to: before, step: .ready,
      ranBefore: last.ranBefore, at: now)
    journal.offAt = last.offAt
    journal.isBack = true
    return journal
  }

  private func turn(
    _ bound: Bound, _ journal: inout Journal, to version: String, step: Journal.Step
  )
    throws
  {
    let generation = bound.record.generation
    func reached(_ step: Journal.Step) throws {
      journal.step = step
      if journal.isBack != true { journal.at = system.now() }
      try journal.write(paths, generation)
    }
    do {
      // Its job first: launchd would start the build of before once more.
      try system.endSessionJob(bound.account)
      try WardenRound.stop(bound.record, system, talk.wait)
      try reached(.stopped)
      try pointCurrent(generation, to: version)
      try reached(step)
    } catch {
      // Without its job nothing would start it again before the next sign-in.
      if bound.record.off == nil, (try? system.isSignedIn(bound.account.uid)) == true {
        do {
          try system.startSession(bound.account, job: Self.signInJob(bound.account))
        } catch {
          talk.say("It does not run now. `xinu-install start \(generation)` starts it")
        }
      }
      throw error
    }
  }

  /// `healthy` once it says by itself that it runs, in this version and since now. One that does not is stopped and stays so:
  /// nothing goes back by itself.
  private func settle(_ bound: Bound, _ journal: inout Journal) throws -> String {
    let generation = bound.record.generation
    guard journal.ranBefore else { return "in place. It was not running, so it was not started" }
    let since = system.now()
    try system.startSession(bound.account, job: Self.signInJob(bound.account))
    while system.now() - since < Self.healthyWithinMs {
      if let status = status(bound.record), let at = status.at, at >= since,
        status.state == .running, status.appVersion == journal.to
      {
        journal.step = .healthy
        journal.at = system.now()
        try journal.write(paths, generation)
        return "healthy"
      }
      talk.wait(2000)
    }
    // As it is now: minutes have passed, and the warden may have written to it. Its own `off` stays its own.
    var record = try record(generation)
    if record.off == nil {
      let at = system.now()
      journal.offAt = at
      try journal.write(paths, generation)
      record.off = .init(at: at, why: .operator)
      try registry.write(record, system)
    }
    try WardenRound.stop(record, system, talk.wait)
    return
      "needs_operator: version \(journal.to) did not say that it runs, so it was stopped. `place --back \(generation)` brings the one before"
  }
}
