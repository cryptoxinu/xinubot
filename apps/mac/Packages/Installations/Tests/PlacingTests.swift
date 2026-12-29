import Foundation
import Testing

@testable import Installations

private let next = InstallationStatus.Ready(
  version: "1.1.0", digest: String(repeating: "b", count: 64))

private func withOwner(_ host: FakeHost) throws -> HostedRecord {
  let record = try host.hosted()
  host.builds["/next/Xinu Host.app"] = next
  try host.says(1) { _ in }
  return record
}

@Test("place.needs_ready: only the build that its person has made ready for")
func needsReady() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  let one = Operator(host)
  // The install id is taken over with the first act.
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1 && one.text.contains("has not agreed"))
  try host.says(1) { $0.ready = .init(version: "1.1.0", digest: String(repeating: "c", count: 64)) }
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
  #expect(
    one.run("place", "1", "/other/Xinu Host.app") == 1 && one.text.contains("signed as this one"))
  let command = Command(
    host, host.paths, ownApp: host.ownApp, operatorUid: 501,
    talk: .init(say: { _ in }, ask: { _ in nil }, wait: { _ in }))
  #expect(command.placed(1) == "1.0.0")
}

@Test(
  "place.other_untouched, place.back: one installation changes its build, and goes back by the operator alone"
)
func placeAndBack() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try withOwner(host)
  let own = host.own
  let one = Operator(host)
  try host.says(1) { $0.ready = next }
  host.onStart = { _ in
    try? host.says(1) { $0.appVersion = "1.1.0" }
  }
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 0, "\(one.text)")
  #expect(one.text == "healthy" && Journal.read(host.paths, 1)?.step == .healthy)
  let current = "\(host.paths.releases(1))/current"
  #expect(try FileManager.default.destinationOfSymbolicLink(atPath: current) == "1.1.0")
  #expect(one.run("place", "--back", "1") == 0 && one.text == "back")
  #expect(try FileManager.default.destinationOfSymbolicLink(atPath: current) == "1.0.0")
  let journal = Journal.read(host.paths, 1)
  #expect(
    Journal.atStart(journal, version: "1.0.0")
      == .putSnapshotBack(from: "1.1.0", at: try #require(journal).at))
  #expect(Journal.atStart(journal, version: "1.1.0") == .nothing)
  // Neither way has launchd started the build of before once more.
  #expect(host.launched == ["1.1.0", "1.0.0"])
  // Once is enough: there is nothing before the one that it went back to.
  #expect(one.run("place", "--back", "1") == 1)
  #expect(host.own == own && host.touchedOwn == [])
  #expect(host.record(1)?.uid == record.uid)
}

@Test(
  "place.unhealthy: a build that does not say that it runs is stopped, and nothing goes back by itself"
)
func unhealthy() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 0)
  #expect(one.text.hasPrefix("needs_operator"))
  #expect(host.record(1)?.off != nil && Journal.read(host.paths, 1)?.step == .placed)
  #expect(
    try FileManager.default.destinationOfSymbolicLink(atPath: "\(host.paths.releases(1))/current")
      == "1.1.0")
}

@Test(
  "place.back_from_unhealthy: the way back starts what `place` had stopped, and nothing that others stopped"
)
func backFromUnhealthy() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  one.run("place", "1", "/next/Xinu Host.app")
  #expect(host.record(1)?.off != nil)
  #expect(one.run("place", "--back", "1") == 0 && one.text == "back", "\(one.text)")
  #expect(host.record(1)?.off == nil && host.launched.last == "1.0.0")
  let works = { host.running[record.uid]?.contains { $0.isOfInstallation && !$0.isHelper } }
  #expect(works() == true)

  // Stopped by the operator after a build that ran well: it goes back, and stays down.
  host.onStart = { _ in
    try? host.says(1) { $0.appVersion = "1.1.0" }
  }
  try host.says(1) { $0.ready = next }
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 0 && one.text == "healthy")
  one.run("stop", "1")
  #expect(one.run("place", "--back", "1") == 0 && one.text.contains("start 1"), "\(one.text)")
  #expect(host.record(1)?.off?.why == .operator && works() == false)
}

@Test("place.stopped_before: one that did not run before is put in place and stays down")
func stoppedBefore() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  let one = Operator(host)
  try host.says(1) { $0.ready = next }
  one.run("stop", "1")
  host.proofUnavailable = true
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1 && host.proofRequests == 1)
  #expect(one.text.contains("waiting") && host.record(1)?.off != nil)
  host.proofUnavailable = false
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 0, "\(one.text)")
  #expect(host.proofRequests == 2)
  #expect(one.text.contains("was not started") && !host.did.contains("startSession xinuhosted1"))
  #expect(host.record(1)?.off != nil)
}

@Test(
  "place.power_cut: cut at each step, current names a whole build and list says what is not confirmed"
)
func powerCut() throws {
  struct Cut: Error {}
  for step in ["copy", "startSession"] {
    let host = try FakeHost()
    defer { host.clean() }
    _ = try withOwner(host)
    try host.says(1) { $0.ready = next }
    host.fails = step
    let one = Operator(host)
    #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
    let command = Command(
      host, host.paths, ownApp: host.ownApp, operatorUid: 501,
      talk: .init(say: { _ in }, ask: { _ in nil }, wait: { _ in }))
    let placed = try #require(command.placed(1))
    #expect(placed == (step == "copy" ? "1.0.0" : "1.1.0"))
    #expect(
      try host.check(build: "\(host.paths.releases(1))/\(placed)/Xinu Host.app").version == placed)
    one.run("list")
    #expect(one.text.contains("has not said that it runs") == (step != "copy"), "\(one.text)")
  }
}

@Test(
  "place.same_version: another build of a version that lies there takes its place, and is the one agreed to"
)
func sameVersion() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  // Copied, and broken off before it was put in place.
  host.fails = "endSessionJob"
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
  let lies = "\(host.paths.releases(1))/1.1.0/Xinu Host.app"
  #expect(try host.check(build: lies) == next)

  let other = InstallationStatus.Ready(version: "1.1.0", digest: String(repeating: "c", count: 64))
  host.builds["/other/Xinu Host.app"] = other
  try host.says(1) { $0.ready = other }
  one.run("place", "1", "/other/Xinu Host.app")
  #expect(try host.check(build: lies) == other)
}

@Test("place.back_resumes: broken off after each write, a second way back ends the same move")
func backResumes() throws {
  enum Cut: CaseIterable { case begun, stopped, turned, noted, cleared }
  for cut in Cut.allCases {
    let host = try FakeHost()
    defer { host.clean() }
    let record = try withOwner(host)
    try host.says(1) { $0.ready = next }
    let one = Operator(host)
    one.run("place", "1", "/next/Xinu Host.app")
    let failed = try #require(Journal.read(host.paths, 1))
    var off = try #require(host.record(1))
    #expect(off.off?.at == failed.offAt && off.off != nil)

    // What lies there when the power went right after that write.
    var journal = Journal(
      op: "x", from: "1.1.0", to: "1.0.0", step: .ready, ranBefore: true, at: host.clock)
    journal.offAt = failed.offAt
    journal.isBack = true
    if cut != .begun { journal.step = .stopped }
    if cut == .noted || cut == .cleared { journal.step = .back }
    try journal.write(host.paths, 1)
    let current = "\(host.paths.releases(1))/current"
    if cut != .begun, cut != .stopped {
      try FileManager.default.removeItem(atPath: current)
      try FileManager.default.createSymbolicLink(
        atPath: current, withDestinationPath: "1.0.0")
      // Whoever starts it now by hand gets its own data all the same.
      #expect(
        Journal.atStart(Journal.read(host.paths, 1), version: "1.0.0")
          == .putSnapshotBack(from: "1.1.0", at: journal.at))
    }
    if cut == .cleared {
      off.off = nil
      try Registry(host.paths).write(off, host)
    }

    one.run("list")
    #expect(one.text.contains("a way back was begun"))
    #expect(one.run("place", "--back", "1") == 0 && one.text == "back", "\(cut): \(one.text)")
    #expect(try FileManager.default.destinationOfSymbolicLink(atPath: current) == "1.0.0")
    let ended = try #require(Journal.read(host.paths, 1))
    #expect(ended.to == "1.0.0" && ended.step == .back && ended.at == journal.at)
    #expect(host.record(1)?.off == nil && host.launched.last == "1.0.0")
    #expect(host.running[record.uid]?.contains { $0.isOfInstallation && !$0.isHelper } == true)
    #expect(one.run("place", "--back", "1") == 1, "\(cut): there is nothing more to go back to")
  }
}

@Test("place.newest_record: what was written to the record while it waited stays")
func newestRecord() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  one.waits = { _ in
    // The warden switches it off in the meantime.
    guard host.launched.last == "1.1.0", var record = host.record(1), record.off == nil else {
      return
    }
    record.off = .init(at: host.clock, why: .warden)
    try? Registry(host.paths).write(record, host)
  }
  one.run("place", "1", "/next/Xinu Host.app")
  #expect(host.record(1)?.off?.why == .warden)
  one.waits = { _ in }
  #expect(one.run("place", "--back", "1") == 0 && one.text.contains("start 1"), "\(one.text)")
  #expect(host.record(1)?.off?.why == .warden)
}

@Test(
  "place.job_put_back: a change that fails after the app was taken out of the session brings it back"
)
func jobPutBack() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  // The link cannot be made while a folder stands in its place.
  let blocked = "\(host.paths.releases(1))/current"
  try FileManager.default.removeItem(atPath: blocked)
  try FileManager.default.createDirectory(atPath: blocked, withIntermediateDirectories: false)
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
  #expect(host.did.last { $0.hasPrefix("startSession") } == "startSession \(record.account)")
  #expect(host.running[record.uid]?.contains(where: \.isHelper) == true)
}

@Test("place.withdrawn: an old status cannot authorize the switch even after a full copy")
func withdrawnBuild() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  try host.says(1) { $0.ready = next }
  host.clock += 1
  let before = host.launched
  let one = Operator(host)
  #expect(one.run("list") == 0 && one.text.contains("ready for 1.1.0, SHA-256 \(next.digest)"))
  one.waits = { _ in try? host.says(1) { _ in } }
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
  #expect(host.launched == before)
  let current = "\(host.paths.releases(1))/current"
  #expect(try FileManager.default.destinationOfSymbolicLink(atPath: current) == "1.0.0")
  #expect(Journal.read(host.paths, 1)?.to != next.version)
}

@Test("place.image: the operator installs the image whose exact digest the person approved")
func approvedImage() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try withOwner(host)
  try host.says(1) { $0.ready = next }
  let image = "\(host.paths.root)/Xinu-Host.dmg"
  try JSONEncoder().encode(next).write(to: URL(fileURLWithPath: image))
  host.onStart = { _ in try? host.says(1) { $0.appVersion = next.version } }
  let one = Operator(host)
  #expect(one.run("place", "1", image) == 0, "\(one.text)")
  #expect(one.text == "healthy")
}
