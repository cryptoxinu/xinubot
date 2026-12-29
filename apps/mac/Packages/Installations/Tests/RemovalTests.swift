import Foundation
import Testing

@testable import Installations

@Test(
  "remove.order and receipt.fields: a signed word is enough, and services are told before the keys go"
)
func order() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  try host.says(1) { $0.retire = .init(choice: .copy, set: "set-20270115-0300") }
  let one = Operator(host)
  one.answers = [record.account, String(record.volumeUUID.prefix(8)), "1", "no"]
  one.waits = { ms in
    guard ms == 5000 else { return }
    // It has read that it is being removed, and is done with its services.
    #expect(host.disks.count == 2 && host.all.count == 3)
    try? host.says(1) { $0.state = InstallationState.stopped.rawValue }
  }
  #expect(one.run("remove", "1") == 0, "\(one.text)")
  let deeds = host.did.filter { $0.hasPrefix("end \(record.uid)") || $0.hasPrefix("delete") }
  #expect(deeds.map { $0.split(separator: " ")[0] } == ["end", "deleteVolume", "deleteAccount"])
  #expect(one.text.contains("The person signed in the app that they leave."))
  #expect(one.text.contains("take \(String(repeating: "e", count: 64)) out of HOST_KEYS"))
  #expect(!one.text.contains("connections at services: "))
  #expect(one.text.contains("the person's own copy and their recovery key"))
}

@Test(
  "remove.resumes: broken off at each step, a second run ends it, and the key stays as long as the volume does"
)
func resumes() throws {
  for step in ["deleteVolume", "deleteAccount", "forgetTraces"] {
    let host = try FakeHost()
    defer { host.clean() }
    let own = host.own
    let record = try host.hosted()
    let one = Operator(host)
    let names = [record.account, String(record.volumeUUID.prefix(8)), "1"]
    host.fails = step
    one.answers = names + [Command.discardWords, "yes"]
    #expect(one.run("remove", "--discard", "1") == 1)
    #expect(one.text.contains("step 5 did not work"), "\(one.text)")
    #expect(
      FileManager.default.fileExists(atPath: host.paths.key(record.account))
        == (step == "deleteVolume"))
    one.answers = ["wrong"]
    #expect(one.run("remove", "--discard", "1") == 1)
    one.answers = names + ["yes"]
    #expect(one.run("remove", "--discard", "1") == 0, "\(step): \(one.text)")
    #expect(host.all.count == 2 && host.disks.count == 1 && host.own == own)
    #expect(host.record(1) == nil && host.touchedOwn == [])
    #expect(!FileManager.default.fileExists(atPath: host.paths.drop(1)))
    #expect(FileManager.default.fileExists(atPath: host.paths.receipt(1)))
  }
}

@Test(
  "remove.offline: one that cannot run is removed too, and the receipt says what nobody confirmed")
func offline() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  host.signedIn.remove(record.uid)
  host.running[record.uid] = []
  let one = Operator(host)
  one.answers = [
    record.account, String(record.volumeUUID.prefix(8)), "1", Command.discardWords, "",
  ]
  #expect(one.run("remove", "--discard", "1") == 0, "\(one.text)")
  #expect(one.text.contains("connections at services: it was not running"))
  #expect(one.text.contains("the operator typed that the data is given up"))
}

@Test("remove.system_restarts: what macOS starts again by itself for that account holds nothing up")
func systemRestarts() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let own = host.own
  let record = try host.hosted()
  host.restartsServices = true
  let one = Operator(host)
  one.answers = [
    record.account, String(record.volumeUUID.prefix(8)), "1", Command.discardWords, "yes",
  ]
  #expect(one.run("remove", "--discard", "1") == 0, "\(one.text)")
  // Its app was not brought back in between by launchd.
  #expect(host.launched == [] && host.all.count == 2 && host.disks.count == 1)
  #expect(host.own == own && host.touchedOwn == [])
}
