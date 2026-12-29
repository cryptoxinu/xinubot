import Foundation
import Testing

@testable import Installations

private func standing(
  _ host: FakeHost, _ record: HostedRecord, _ change: (inout HostedRecord) -> Void = { _ in },
  bound: Bool = true, marked: Bool = true
) -> Standing {
  var seen = record
  change(&seen)
  return Registry(host.paths).standing(
    account: seen.account, uuid: seen.accountUUID, uid: seen.uid, volume: seen.volumeUUID,
    bound: bound ? Binding(generation: record.generation, volumeUUID: record.volumeUUID) : nil,
    marked: marked)
}

@Test("registry.own_untouched: the operator's own starts the same whatever lies in the registry")
func ownUntouched() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let own = {
    Registry(host.paths).standing(
      account: "xinubot", uuid: host.all[1].uuid, uid: 21_000, volume: "any", bound: nil,
      marked: VolumeList.isHosted("xinubot", host.paths))
  }
  #expect(own() == .own)
  _ = try host.hosted()
  #expect(own() == .own)
  try RootFile.write(Data("{".utf8), to: host.paths.record(1), mode: 0o444)
  #expect(own() == .own)
  try FileManager.default.removeItem(atPath: host.paths.registry)
  #expect(own() == .own)
}

@Test("registry.fail_closed: a hosted one starts on its own record alone")
func failClosed() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  #expect(standing(host, record) == .hosted(record))
  // The first start, with nothing stored yet.
  #expect(standing(host, record, bound: false) == .hosted(record))
  #expect(standing(host, record, { $0.volumeUUID = UUID().uuidString }) == .refused(.otherVolume))
  #expect(standing(host, record, { $0.accountUUID = UUID().uuidString }) == .refused(.otherAccount))
  #expect(standing(host, record, { $0.account = "renamed" }) == .refused(.otherAccount))

  let path = host.paths.record(1)
  let kept = try #require(FileManager.default.contents(atPath: path))
  // Doubled, damaged, swapped and gone.
  var second = record
  second.generation = 2
  second.account = HostedRecord.accountName(2)
  try Registry(host.paths).write(second, host)
  #expect(standing(host, record) == .refused(.doubled))
  try FileManager.default.removeItem(atPath: host.paths.record(2))
  try RootFile.write(kept.dropLast(20), to: path, mode: 0o400)
  #expect(standing(host, record) == .refused(.unreadable))
  try FileManager.default.removeItem(atPath: path)
  #expect(standing(host, record) == .refused(.missing))
  // Root's list says whose the account is, before anything was stored.
  #expect(VolumeList.isHosted(record.account, host.paths))
  #expect(standing(host, record, bound: false) == .refused(.missing))
}

@Test("registry.rebind: a removed record that is put back under a new number is refused")
func rebind() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  var moved = record
  moved.generation = 4
  moved.account = HostedRecord.accountName(4)
  try FileManager.default.removeItem(atPath: host.paths.record(1))
  try Registry(host.paths).write(moved, host)
  let seen = Registry(host.paths).standing(
    account: moved.account, uuid: record.accountUUID, uid: record.uid, volume: record.volumeUUID,
    bound: Binding(generation: 1, volumeUUID: record.volumeUUID), marked: true)
  #expect(seen == .refused(.otherGeneration))
}

@Test("registry.generation_once: a number is never given twice")
func generationOnce() throws {
  let host = try FakeHost()
  defer { host.clean() }
  let record = try host.hosted()
  let one = Operator(host)
  one.answers = [
    record.account, String(record.volumeUUID.prefix(8)), "1", Command.discardWords, "yes",
  ]
  #expect(one.run("remove", "--discard", "1") == 0, "\(one.text)")
  #expect(try Registry(host.paths).nextGeneration() == 2)
  #expect(one.run("start", "1") == 1)
  #expect(one.text.contains("was removed"))
  try host.measured()
  #expect(one.run("add", "--name", "Kim") == 0, "\(one.text)")
  #expect(host.record(2) != nil && host.record(1) == nil)
}
