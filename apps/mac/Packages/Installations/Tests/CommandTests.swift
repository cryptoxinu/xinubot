import Foundation
import Testing

@testable import Installations

private func confirmed(_ record: HostedRecord) -> [String] {
  [record.account, String(record.volumeUUID.prefix(8)), String(record.generation)]
}

@Test(
  "lifecycle.add_remove: one act makes all of it, one act takes all of it, and the operator's own is as before"
)
func addRemove() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let own = host.own
  let record = try host.hosted()
  #expect(host.did.contains("makeVolume XinuHosted1 30"))
  #expect(FileManager.default.fileExists(atPath: host.paths.heavyLock))
  let opener = try #require(FileManager.default.contents(atPath: host.paths.opener(record.account)))
  #expect(!String(decoding: opener, as: UTF8.self).contains("secret"))

  var round = WardenRound(host, host.paths)
  try round.step { host.clock += $0 }
  #expect(FileManager.default.fileExists(atPath: host.paths.host))
  let one = Operator(host)
  one.answers = confirmed(record) + [Command.discardWords, "yes"]
  #expect(one.run("remove", "--discard", "1") == 0, "\(one.text)")
  #expect(host.all.count == 2 && host.disks.count == 1)
  // The last one takes with it what watched over it, and the word that somebody else is here.
  #expect(host.did.contains("endJob \(HostPaths.wardenLabel)"))
  let left = [
    host.paths.home(ofVolume: record.account), host.paths.openerJob(record.account),
    host.paths.releases(1), host.paths.drop(1), host.paths.statusFolder(1),
    host.paths.wardenJob, host.paths.host, host.paths.heavyLock, host.paths.adding,
  ].filter { FileManager.default.fileExists(atPath: $0) }
  #expect(left == [])
  #expect(host.own == own)
  #expect(host.touchedOwn == [])
}

@Test(
  "operator.own_refused: no act reaches the operator's own, by a number, a name or a changed record"
)
func ownRefused() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let own = host.own
  let one = Operator(host)
  #expect(Asked.read(["remove", "xinubot"]) == nil && Asked.read(["stop", "0"]) == nil)
  #expect(Asked.read(["remove", "--discard", "/Users/owner"]) == nil)

  // A record that somebody has led to the operator's own account, or to its volume.
  let forged: [(inout HostedRecord) -> Void] = [
    {
      $0.uid = 21_000
      $0.accountUUID = host.all[1].uuid
    },
    {
      $0.uid = 501
      $0.accountUUID = host.all[0].uuid
    },
    { $0.volumeUUID = host.disks[0].uuid },
  ]
  for (n, change) in forged.enumerated() {
    var other = record
    change(&other)
    try Registry(host.paths).write(other, host)
    for act in [["remove", "--discard", "1"], ["place", "1", host.ownApp], ["start", "1"]] {
      one.answers = confirmed(other) + [Command.discardWords, "yes"]
      let asked = try #require(Asked.read(act))
      #expect(
        Command(
          host, host.paths, ownApp: host.ownApp, operatorUid: 501,
          talk: .init(
            say: { _ in }, ask: { _ in one.answers.isEmpty ? nil : one.answers.removeFirst() },
            wait: { _ in })
        ).run(asked) == 1, "\(act) with forged record \(n)")
    }
    if n < 2 { #expect(one.run("stop", "1") == 1) }
  }
  #expect(host.own == own)
  #expect(host.touchedOwn == [])
}

@Test("remove.asks: a wrong word, or none, changes nothing")
func removeAsks() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let before = host.did
  let one = Operator(host)
  let right = confirmed(record)
  let wrong: [[String]] = [
    [], ["xinubot"] + right.dropFirst(), [right[0], "00000000", right[2]],
    [right[0], right[1], "2"],
    right + ["yes"],
  ]
  for answers in wrong {
    one.answers = answers
    #expect(one.run("remove", "--discard", "1") == 1)
    #expect(one.text.hasSuffix("Nothing was changed"))
  }
  // Without the person's word, and without the operator's.
  one.answers = right
  #expect(one.run("remove", "1") == 1)
  #expect(host.did == before && host.record(1) != nil)
}

@Test("add.undo: whatever fails, what was made before it is taken away, and the number is spent")
func addUndo() throws {
  for step in [
    "makeAccount", "makeKey", "makeVolume", "openVolume", "copy", "give", "letRead",
    "startAtSignIn",
  ] {
    let host = try FakeHost()
    defer { host.clean() }
    try host.measured()
    let own = host.own
    let one = Operator(host)
    host.fails = step
    #expect(one.run("add", "--name", "Sam") == 1, "\(step)")
    #expect(host.all.count == 2 && host.disks.count == 1, "\(step)")
    #expect(host.record(1) == nil && host.own == own, "\(step)")
    for path in [
      host.paths.home(ofVolume: "xinuhosted1"), host.paths.releases(1), host.paths.drop(1),
    ] {
      #expect(!FileManager.default.fileExists(atPath: path), "\(step): \(path)")
    }
    #expect(try Registry(host.paths).nextGeneration() == 2, "\(step)")
  }
}

private func nothingOf(_ n: Int, _ host: FakeHost) -> Bool {
  let name = HostedRecord.accountName(n)
  return !host.all.contains { $0.name == name }
    && !host.disks.contains { $0.name == HostedRecord.volumeName(n) } && host.record(n) == nil
    && [
      host.paths.home(ofVolume: name), host.paths.releases(n), host.paths.drop(n),
      host.paths.statusFolder(n), host.paths.openerJob(name), host.paths.adding,
    ].allSatisfy { !FileManager.default.fileExists(atPath: $0) }
}

@Test(
  "add.undo_whole: what was made and failed only then is taken away too, and what stays is said")
func addUndoWhole() throws {
  for step in ["makeAccount", "makeVolume"] {
    let host = try FakeHost()
    defer { host.clean() }
    try host.measured()
    let one = Operator(host)
    host.failsAfter = step
    #expect(one.run("add", "--name", "Sam") == 1 && one.text.hasSuffix("was taken away again"))
    #expect(nothingOf(1, host), "\(step)")
  }
  let host = try FakeHost()
  defer { host.clean() }
  try host.measured()
  let one = Operator(host)
  (host.failsAfter, host.fails) = ("makeVolume", "deleteVolume")
  #expect(one.run("add", "--name", "Sam") == 1)
  #expect(one.text.contains("could not be taken away whole: macOS said no to deleteVolume"))
  // The key stays as long as the volume does.
  #expect(FileManager.default.fileExists(atPath: host.paths.key("xinuhosted1")))
  one.run("list")
  #expect(one.text.contains("number 1 was begun and is not finished"))
  one.answers = ["yes"]
  #expect(one.run("add", "--name", "Sam") == 0, "\(one.text)")
  #expect(nothingOf(1, host) && host.record(2) != nil)
}

@Test(
  "add.power_cut: cut at each step, the next one finishes it or clears it, and is refused by nothing"
)
func addPowerCut() throws {
  for step in [
    "makeAccount", "makeKey", "makeVolume", "openVolume", "copy", "give", "letRead",
    "startAtSignIn",
  ] {
    let host = try FakeHost()
    defer { host.clean() }
    try host.measured()
    let own = host.own
    let one = Operator(host)
    host.cutAt = step
    #expect(one.run("add", "--name", "Sam") == 1, "\(step)")
    (host.cutAt, host.isCut) = (nil, false)
    if step == "startAtSignIn" {
      #expect(one.run("add", "--name", "Kim") == 0, "\(one.text)")
      #expect(host.record(1)?.operatorName == "Sam" && host.did.last == "startAtSignIn xinuhosted1")
      #expect(!FileManager.default.fileExists(atPath: host.paths.adding))
    } else {
      // It names what it takes, and nothing goes without a yes.
      let before = host.did
      #expect(one.run("add", "--name", "Kim") == 1 && one.text.contains("the account xinuhosted1"))
      #expect(host.did == before, "\(step)")
      one.answers = ["yes"]
      #expect(one.run("add", "--name", "Kim") == 0, "\(step): \(one.text)")
      #expect(nothingOf(1, host) && host.record(2)?.operatorName == "Kim", "\(step)")
    }
    #expect(host.all.count == 3 && host.disks.count == 2, "\(step)")
    #expect(host.own == own && host.touchedOwn == [], "\(step)")
  }
}

@Test("add.never_theirs: an account that took the name since is left alone")
func addNeverTheirs() throws {
  for change in [
    { (one: inout HostAccount) in one.isAdmin = true },
    { (one: inout HostAccount) in one.uid = 501 },
    { (one: inout HostAccount) in one.uuid = UUID().uuidString },
  ] {
    let host = try FakeHost()
    defer { host.clean() }
    try host.measured()
    let one = Operator(host)
    host.cutAt = "makeKey"
    one.run("add", "--name", "Sam")
    (host.cutAt, host.isCut) = (nil, false)
    change(&host.all[2])
    one.answers = ["yes"]
    #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("left alone"))
    #expect(host.all.count == 3 && !host.did.contains("deleteAccount xinuhosted1"))
  }
}

@Test("add.roots_app: root starts nothing from an app that others can change")
func addRootsApp() throws {
  let host = try FakeHost()
  defer { host.clean() }
  host.rootsApp = false
  let one = Operator(host)
  #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("install-mac.sh"))
  #expect(host.did == [] && !FileManager.default.fileExists(atPath: host.paths.wardenJob))
}

@Test("add.refuses_second, add.waits_for_measurement, and a host without the room")
func admission() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let one = Operator(host)
  // The first call only begins to measure.
  #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("measured from now on"))
  #expect(host.did == ["startJob \(HostPaths.wardenLabel)"])
  #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("come back after"))
  try host.measured(freeMB: 7_999)
  #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("8000 MB are needed"))
  try host.measured(freeDiskGB: 129)
  #expect(one.run("add", "--name", "Sam") == 1 && one.text.contains("have to stay free"))
  #expect(host.all.count == 2)
  _ = try host.hosted()
  #expect(one.run("add", "--name", "Kim") == 1)
  #expect(one.text == "This computer has room for one hosted bot.")
}

@Test("limits.admission, and a disk limit under what is used")
func limits() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try host.hosted()
  let one = Operator(host)
  #expect(one.run("limits", "1", "--peak-mb", "3000", "--runs", "1") == 0, "\(one.text)")
  #expect(host.record(1)?.limits == .init(diskGB: 30, peakMB: 3000, runs: 1))
  #expect(
    one.run("limits", "1", "--peak-mb", "7500") == 1 && one.text.contains("are needed for both"))
  host.disks[1].usedGB = 20
  #expect(one.run("limits", "1", "--disk-gb", "10") == 1 && one.text.contains("uses 20 GB already"))
}

@Test("stop.one_account: everything of that account ends but its session, and nobody else's")
func stopOne() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let own = host.own
  host.isStubborn = true
  let one = Operator(host)
  #expect(one.run("stop", "1") == 0, "\(one.text)")
  // Its session, and the app that launchd brought back: it rests.
  #expect(host.running[record.uid]?.map(\.isHelper) == [false, true])
  #expect(host.running[record.uid]?.first?.pid == 100)
  #expect(host.record(1)?.off?.why == .operator)
  #expect(host.signedIn.contains(record.uid))
  #expect(
    host.did.filter { $0.hasPrefix("end") } == [
      "end \(record.uid) 101,102,103 asked", "end \(record.uid) 101,102,103 by force",
    ])
  #expect(host.own == own)
  let lines = ActLog(host.paths).all().filter { $0.kind == .stop }
  #expect(lines.count == 1 && lines[0].appliedAt != nil && lines[0].result == "done")
  #expect(one.run("start", "1") == 0 && host.record(1)?.off == nil)
}

@Test(
  "list.hostile_status and list.old_status: nothing that an installation wrote is printed but words of the lists"
)
func hostileStatus() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let one = Operator(host)
  let mark = "QX7MARKZ"
  for hostile in [
    "\(mark)", "\u{1B}[2J\(mark)", "$(touch \(mark))", "fault:\(mark)", "1.0.0-\(mark)",
    "../\(mark)",
  ] {
    let all: [String: Any] = [
      "v": 1, "at": host.clock, "state": hostile, "appVersion": hostile, "installId": hostile,
      "daemonKeyHash": hostile, "linkId": hostile, "startedAt": hostile, "carriedAt": hostile,
      "ready": ["version": hostile, "digest": hostile],
      "retire": ["choice": hostile, "set": hostile],
      "restoredFrom": hostile, hostile: hostile,
    ]
    try JSONSerialization.data(withJSONObject: all).write(
      to: URL(fileURLWithPath: host.paths.status(1)))
    for act in [["list"], ["invite", "1"], ["stop", "1"], ["start", "1"], ["remove", "1"]] {
      let asked = try #require(Asked.read(act))
      var said: [String] = []
      let command = Command(
        host, host.paths, ownApp: host.ownApp, operatorUid: 501,
        talk: .init(say: { said.append($0) }, ask: { _ in nil }, wait: { host.clock += $0 }))
      _ = command.run(asked)
      #expect(!said.joined().contains(mark), "\(act): \(said)")
    }
    host.running[record.uid] = [.init(pid: 100, memoryMB: 1, cpuMs: 0, isSession: true)]
  }
  for file in try FileManager.default.subpathsOfDirectory(atPath: host.paths.root)
  where !file.hasPrefix("status/") {
    let bytes = FileManager.default.contents(atPath: "\(host.paths.root)/\(file)") ?? Data()
    #expect(!String(decoding: bytes, as: UTF8.self).contains(mark), "\(file)")
  }

  // An old one says nothing of now, and a volume that is closed is seen from the system.
  try host.says(1) { $0.appVersion = "9.8.7" }
  one.run("list")
  #expect(one.text.contains("running") && one.text.contains("9.8.7"))
  host.clock += SeenStatus.freshMs + 1
  one.run("list")
  #expect(!one.text.contains("running") && !one.text.contains("9.8.7"))
  host.disks[1].openAt = nil
  one.run("list")
  #expect(one.text.contains("number 1, account xinuhosted1: locked"))
}

@Test("an installation in the place of another one: only list and stop work on it")
func mismatch() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let one = Operator(host)
  try host.says(1) { _ in }
  #expect(
    one.run("stop", "1") == 0 && host.record(1)?.installId == "01234567-89ab-4cde-8f01-23456789abcd"
  )
  try host.says(1) { $0.installId = "ffffffff-ffff-4fff-8fff-ffffffffffff" }
  one.answers = confirmed(record) + [Command.discardWords]
  #expect(one.run("remove", "--discard", "1") == 1 && one.text.hasPrefix("identity_mismatch"))
  #expect(one.run("start", "1") == 1)
  #expect(one.run("stop", "1") == 0)
  one.run("list")
  #expect(one.text.contains("identity_mismatch"))
  // After a restore it names the one it came from.
  try host.says(1) {
    $0.installId = "ffffffff-ffff-4fff-8fff-ffffffffffff"
    $0.restoredFrom = "01234567-89ab-4cde-8f01-23456789abcd"
  }
  #expect(one.run("start", "1") == 0, "\(one.text)")
  #expect(host.record(1)?.installId == "ffffffff-ffff-4fff-8fff-ffffffffffff")
}

@Test("invite.fields: the link, the daemon's hash and the operator's name, and no secret")
func invite() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try host.hosted()
  let one = Operator(host)
  #expect(one.run("invite", "1") == 1)
  try host.says(1) { _ in }
  #expect(one.run("invite", "1") == 0, "\(one.text)")
  let body = one.text.replacingOccurrences(of: "xinubot://join/", with: "")
    .replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
  let bytes = try #require(
    Data(base64Encoded: body + String(repeating: "=", count: (4 - body.count % 4) % 4)))
  let sent = try JSONDecoder().decode(Invitation.self, from: bytes)
  #expect(sent.hosted && sent.generation == 1 && sent.operatorName == "Sam")
  #expect(sent.link.id == String(repeating: "e", count: 64))
  #expect(sent.daemonKeyHash == String(repeating: "d", count: 43))
}

@Test("record.stays_readable: after each act the account may still read its record and its acts")
func staysReadable() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let one = Operator(host)
  for act in [["stop", "1"], ["start", "1"], ["limits", "1", "--runs", "1"]] {
    #expect(
      Command(
        host, host.paths, ownApp: host.ownApp, operatorUid: 501,
        talk: .init(say: { _ in }, ask: { _ in nil }, wait: { host.clock += $0 })
      ).run(try #require(Asked.read(act))) == 0)
    #expect(host.mayRead(record.account, host.paths.record(1)), "\(act)")
    #expect(host.mayRead(record.account, host.paths.droppedActs(1)), "\(act)")
  }
  #expect(one.run("list") == 0)
}

@Test(
  "status.pipe: a pipe or a link in the place of the status file is no file, and nobody waits for it"
)
func statusPipe() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try host.hosted()
  try host.says(1) { _ in }
  let path = host.paths.status(1)
  let read = { SeenStatus(path: path, now: host.clock) }
  #expect(read()?.state == .running)
  let kept = "\(path).kept"
  try FileManager.default.moveItem(atPath: path, toPath: kept)
  try FileManager.default.createSymbolicLink(atPath: path, withDestinationPath: kept)
  #expect(read() == nil)
  try FileManager.default.removeItem(atPath: path)
  #expect(mkfifo(path, 0o644) == 0)
  #expect(read() == nil)
  #expect(Operator(host).run("list") == 0)
}

@Test("acts.failed: an act that failed is not told, and holds up none that comes after it")
func failedActs() throws {
  let host = try FakeHost()
  defer { host.clean() }
  _ = try host.hosted()
  let next = InstallationStatus.Ready(version: "1.1.0", digest: String(repeating: "b", count: 64))
  host.builds["/next/Xinu Host.app"] = next
  try host.says(1) { $0.ready = next }
  let one = Operator(host)
  host.fails = "copy"
  #expect(one.run("place", "1", "/next/Xinu Host.app") == 1)
  #expect(one.run("stop", "1") == 0)
  let told = ActsReader(host.paths, generation: 1).after(0)
  #expect(told.map(\.kind) == ["stopped"] && told.allSatisfy { $0.appliedAt != nil })
}
