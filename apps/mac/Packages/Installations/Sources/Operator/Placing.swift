import Foundation

/// Each installation runs its own copy of the app, from a folder of its own that root owns (R-254). Nothing here names the
/// app of the operator, or of another number.
extension Command {
  static let appName = "Xinu Host.app"
  static let healthyWithinMs = 3 * 60 * 1000

  func current(_ generation: Int) -> String { "\(paths.releases(generation))/current" }
  /// The version that `current` names, and nil when it names none.
  func placed(_ generation: Int) -> String? {
    let to = try? FileManager.default.destinationOfSymbolicLink(atPath: current(generation))
    return to.flatMap(SeenStatus.version)
  }

  /// Beside the older ones, whole or not at all.
  func bring(_ build: String, _ version: String, _ generation: Int) throws {
    let folder = "\(paths.releases(generation))/\(version)"
    let files = FileManager.default
    if files.fileExists(atPath: "\(folder)/\(Self.appName)") { return }
    let fresh = "\(paths.releases(generation))/.new-\(version)"
    try? files.removeItem(atPath: fresh)
    try files.createDirectory(
      atPath: fresh, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    try system.copy(build: build, to: "\(fresh)/\(Self.appName)")
    // The copy and not what it was made from: that could have been changed in between.
    guard try system.check(build: "\(fresh)/\(Self.appName)").version == version else {
      try? files.removeItem(atPath: fresh)
      throw ActFault("the build changed while it was copied. Nothing was put in place")
    }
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
      bound.record.installId == nil || (status?.fresh == true && status?.carriedAt == nil)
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
    try logged(.place, generation) {
      var journal = Journal(
        op: UUID().uuidString.lowercased(), from: from, to: made.version, step: .ready,
        ranBefore: runs, at: system.now())
      try journal.write(paths, generation)
      try bring(build, made.version, generation)
      try turn(bound, &journal, to: made.version, step: .placed)
      talk.say(try settle(bound, &journal))
    }
  }

  /// Back to the version before, which nothing does by itself.
  func placeBack(_ generation: Int) throws {
    let bound = try bound(generation)
    guard let last = Journal.read(paths, generation), let before = last.from, last.step != .back,
      FileManager.default.fileExists(
        atPath: "\(paths.releases(generation))/\(before)/\(Self.appName)")
    else { throw ActFault("there is no version before this one. Nothing was changed") }
    try logged(.placeBack, generation) {
      var journal = Journal(
        op: UUID().uuidString.lowercased(), from: last.to, to: before, step: .ready,
        ranBefore: last.ranBefore, at: system.now())
      var record = bound.record
      let isOffByPlace = last.offAt != nil && record.off?.at == last.offAt
      try turn(bound, &journal, to: before, step: .back)
      if journal.ranBefore, isOffByPlace {
        record.off = nil
        try registry.write(record, system)
      }
      if record.off != nil {
        talk.say("back. It is stopped, and `xinu-install start \(generation)` starts it")
      } else if try !system.isSignedIn(bound.account.uid) {
        talk.say("back. It starts when you sign in to \(bound.account.name) at this Mac")
      } else {
        try system.startSession(bound.account, job: Self.signInJob(bound.account))
        talk.say("back")
      }
    }
  }

  private func turn(
    _ bound: Bound, _ journal: inout Journal, to version: String, step: Journal.Step
  )
    throws
  {
    let generation = bound.record.generation
    // Its job first: launchd would start the build of before once more.
    try system.endSessionJob(bound.account)
    try WardenRound.stop(bound.record, system, talk.wait)
    journal.step = .stopped
    journal.at = system.now()
    try journal.write(paths, generation)
    try pointCurrent(generation, to: version)
    journal.step = step
    journal.at = system.now()
    try journal.write(paths, generation)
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
    var record = bound.record
    let at = system.now()
    journal.offAt = at
    try journal.write(paths, generation)
    record.off = .init(at: at, why: .operator)
    try registry.write(record, system)
    try WardenRound.stop(record, system, talk.wait)
    return
      "needs_operator: version \(journal.to) did not say that it runs, so it was stopped. `place --back \(generation)` brings the one before"
  }
}
