import Foundation
import HelperCore
import HelperTestSupport
import Testing
import XinuProtocol
import XinuSigning

@testable import Backup

private let blob = "blobs/\(String(repeating: "ab", count: 32)).age"
private let set = "20261224T033000Z-e7-s1200"

@Suite("backup-place") struct PlaceTests {
  @Test func onlyNamesOfOursExist() {
    let good = [
      "format.json", "claim.age", "ledger.age", blob, "sets/\(set)/db.age",
      "sets/\(set)/manifest.age", "sets/\(set)/kept.age",
    ]
    for name in good { #expect(StoredName.isOurs(name), "\(name)") }
    let bad = [
      "", "/", "other.txt", "../format.json", "/format.json", "blobs/x.age", "blobs/",
      blob.uppercased(), "blobs/../\(blob)", "\(blob)/", "\(blob)\n", "sets/\(set)",
      "sets/\(set)/other.age",
      "sets/../db.age", "sets/20261332T033000Z-e7-s1/db.age", "sets/20260231T033000Z-e7-s1/db.age",
      "sets/20261224T033000Z-e07-s1/db.age", "sets/20261224T033000Z-e7-s1/../../format.json",
      "sets/٢٠٢٦1224T033000Z-e7-s1/db.age",
    ]
    for name in bad { #expect(!StoredName.isOurs(name), "\(name)") }
  }

  @Test func aSetSaysWhenAndHowFar() throws {
    let one = try #require(SetName(set))
    #expect(one.at == Date(timeIntervalSince1970: 1_798_083_000))
    // The order is that of the data, not of the clock.
    let later = try #require(SetName("20200101T000000Z-e8-s1"))
    #expect(one < later)
    #expect(try one < #require(SetName("20200101T000000Z-e7-s1201")))
  }

  @Test func aFileGoesThereAndComesBack() throws {
    let scratch = try Scratch()
    let place = FolderPlace(root: try scratch.folder("disk"), data: try scratch.folder("data"))
    let text = String(repeating: "sealed ", count: 400_000)
    let from = try scratch.write("data/out", text)
    for name in [blob, "sets/\(set)/db.age", "format.json"] {
      let stored = try place.put(name, from: from)
      #expect(stored == BackupStored(sha256: sha256Hex(text), size: text.utf8.count))
      let back = scratch.root.appending(path: "data/in")
      #expect(try place.get(name, to: back) == stored)
      #expect(try Data(contentsOf: back) == Data(text.utf8))
      #expect(
        try FileManager.default.attributesOfItem(atPath: back.path)[.posixPermissions] as? Int
          == 0o600)
    }
    #expect(try place.list("").map(\.name) == [blob, "format.json", "sets/\(set)/db.age"])
    #expect(try place.list("blobs/a").map(\.size) == [text.utf8.count])
    #expect(try place.list("blobs/b").isEmpty)
    #expect(try place.list("sets/").count == 1)
    #expect(scratch.files("disk").count == 3, "no part of a file stays")

    try place.remove("sets/\(set)/db.age")
    try place.remove("sets/\(set)/db.age")
    #expect(
      !FileManager.default.fileExists(atPath: scratch.root.appending(path: "disk/sets/\(set)").path)
    )
    #expect(failure { try place.get("sets/\(set)/db.age", to: from) }?.code == .notFound)
  }

  @Test func whatIsNotOursStaysUnseenAndUntouched() throws {
    let scratch = try Scratch()
    let place = FolderPlace(root: try scratch.folder("disk"), data: try scratch.folder("data"))
    try scratch.write("disk/photo.jpg", "mine")
    try scratch.write("disk/sets/\(set)/note.txt", "mine")
    try scratch.write("disk/sets/\(set)/db.age", "sealed")
    #expect(try place.list("").map(\.name) == ["sets/\(set)/db.age"])
    try place.remove("sets/\(set)/db.age")
    #expect(scratch.files("disk") == ["photo.jpg", "sets/\(set)/note.txt"])
    for name in ["photo.jpg", "../data/x", "sets/\(set)/note.txt"] {
      #expect(failure { try place.remove(name) }?.code == .invalidArgument)
    }
    #expect(scratch.files("disk").count == 2)
  }

  /// The daemon may write in its folder, and has fewer rights than this app.
  @Test func aLinkLeadsNowhere() async throws {
    let scratch = try Scratch()
    let (data, disk) = (try scratch.folder("data"), try scratch.folder("disk"))
    let memory = MemoryPlace()
    memory.save(try BackupPlace(disk))
    let helper = BackupNamespace(memory: memory, data: data)
    let name = JSONValue.object(["name": .string(blob)])
    try scratch.write("private/\(blob)", "of somebody else")
    let links = FileManager.default
    _ = try scratch.folder("data/backup")
    for folder in ["outbox", "inbox"] {
      try links.createSymbolicLink(
        at: data.appending(path: "backup/\(folder)"),
        withDestinationURL: scratch.root.appending(path: "private"))
    }
    await #expect(throws: HelperFailure.self) { try await helper.handle(.backupPut, name) }
    #expect(scratch.files("disk").isEmpty)
    try scratch.write("disk/\(blob)", "sealed")
    await #expect(throws: HelperFailure.self) { try await helper.handle(.backupGet, name) }
    #expect(
      try Data(contentsOf: scratch.root.appending(path: "private/\(blob)"))
        == Data("of somebody else".utf8))

    // The same with the file itself.
    try links.removeItem(at: data.appending(path: "backup/outbox"))
    _ = try scratch.folder("data/backup/outbox/blobs")
    try links.createSymbolicLink(
      at: data.appending(path: "backup/outbox/\(blob)"),
      withDestinationURL: scratch.root.appending(path: "private/\(blob)"))
    try links.removeItem(at: disk.appending(path: "blobs"))
    await #expect(throws: HelperFailure.self) { try await helper.handle(.backupPut, name) }
    #expect(scratch.files("disk").isEmpty)
  }

  @Test func theHelperCopiesBetweenItsTwoFoldersAndThePlace() async throws {
    let scratch = try Scratch()
    let (data, disk) = (try scratch.folder("data"), try scratch.folder("disk"))
    let memory = MemoryPlace()
    let helper = BackupNamespace(memory: memory, data: data)
    let schema = HelperSchema.shared
    let ask = { @Sendable (method: HelperMethod, params: JSONObject) in
      try schema.check(method, from: "daemon", params: .object(params))
      let answer = try await helper.handle(method, .object(params))
      try schema.check(method, result: answer)
      return answer.object
    }
    #expect(try await ask(.backupStat, [:])["present"] == .bool(false))
    await #expect(throws: PlaceFault.missing) {
      try await ask(.backupList, ["prefix": .string("")])
    }

    memory.save(try BackupPlace(disk))
    try scratch.write("data/backup/outbox/\(blob)", "sealed")
    let put = try await ask(.backupPut, ["name": .string(blob)])
    #expect(put["sha256"] == .string(sha256Hex("sealed")))
    _ = try scratch.folder("data/backup/inbox/blobs")
    #expect(try await ask(.backupGet, ["name": .string(blob)]) == put)
    #expect(scratch.files("data") == ["backup/inbox/\(blob)", "backup/outbox/\(blob)"])
    _ = try await ask(.backupRemove, ["name": .string(blob)])
    #expect(scratch.files("disk").isEmpty)
    await #expect(throws: HelperFailure.self) {
      try await ask(.backupPut, ["name": .string("../../x")])
    }
    #expect(try await ask(.backupStat, [:])["present"] == .bool(true))
  }

  /// A disk image is a disk that can be full and can be pulled out.
  @Test func aFullDiskAndOneThatIsPulledOut() async throws {
    let scratch = try Scratch()
    let image = try TestDisk(in: scratch)
    defer { image.eject() }
    let place = try BackupPlace(image.volume)
    #expect(try place.folder() != nil)
    let folder = FolderPlace(root: try place.folder(), data: try scratch.folder("data"))
    #expect(try folder.stat().present)
    let small = try scratch.write("data/small", "sealed")
    _ = try folder.put("format.json", from: small)
    let large = try scratch.write("data/large", String(repeating: "x", count: 40_000_000))
    #expect(failure { try folder.put(blob, from: large) } == PlaceFault.full)
    #expect(try folder.list("").map(\.name) == ["format.json"])
    #expect(
      try FileManager.default.contentsOfDirectory(atPath: image.volume.path).filter {
        $0.hasPrefix(".part")
      }.isEmpty)

    image.eject()
    #expect(try place.folder() == nil)
    #expect(failure { try folder.put("format.json", from: small) } == PlaceFault.missing)
    #expect(failure { try folder.list("") } == PlaceFault.missing)
    #expect(try !folder.stat().present)
  }
}

/// BR-1: "it is empty" and "I cannot read it" are two answers, as the daemon deletes what no listed set needs.
@Suite("backup-list") struct ListTests {
  private let other = "20261223T033000Z-e7-s1100"

  private func disk() throws -> (scratch: Scratch, place: FolderPlace) {
    let scratch = try Scratch()
    for set in [set, other] { try scratch.write("disk/sets/\(set)/manifest.age", "sealed") }
    for name in [blob, "format.json"] { try scratch.write("disk/\(name)", "sealed") }
    return (
      scratch, FolderPlace(root: try scratch.folder("disk"), data: try scratch.folder("data"))
    )
  }

  @Test(arguments: ["disk", "disk/sets", "disk/sets/\(set)", "disk/blobs"])
  func whatCannotBeReadIsNotEmpty(folder: String) throws {
    let (scratch, place) = try disk()
    #expect(try place.list("").count == 4)
    try scratch.closed(folder) {
      #expect(failure { try place.list("") } == PlaceFault.unreadable)
    }
    #expect(try place.list("").count == 4)
  }

  @Test func onlyWhatWasNeverMadeIsEmpty() throws {
    let scratch = try Scratch()
    let place = FolderPlace(root: try scratch.folder("disk"), data: try scratch.folder("data"))
    for prefix in ["", "sets/", "blobs/a"] { #expect(try place.list(prefix).isEmpty) }
  }

  /// Another program, or a disk that is pulled out, takes a folder away between two of its names.
  @Test func aFolderThatGoesHalfwayGivesNoShorterList() throws {
    for goes in ["sets/\(other)", "blobs/\(blob.dropFirst(6))"] {
      let (scratch, sound) = try disk()
      var place = sound
      place.names = { folder in
        let names = try Files.names(in: folder, .place)
        if names.contains(where: { goes.hasSuffix($0) }) {
          try FileManager.default.removeItem(at: scratch.root.appending(path: "disk/\(goes)"))
        }
        return names
      }
      #expect(failure { try place.list("") } == PlaceFault.unreadable, "\(goes)")
    }
    let (scratch, sound) = try disk()
    var place = sound
    place.names = { folder in
      let names = try Files.names(in: folder, .place)
      if folder.lastPathComponent == "sets" {
        try FileManager.default.removeItem(at: scratch.root.appending(path: "disk"))
      }
      return names
    }
    #expect(failure { try place.list("") } == PlaceFault.missing)
  }

  /// BR-28: the disk goes after the look at it, and before that at the folder of the files.
  @Test func aDiskThatGoesInBetweenIsNotEmpty() throws {
    let (scratch, sound) = try disk()
    var place = sound
    place.names = { folder in
      let names = try Files.names(in: folder, .place)
      try FileManager.default.removeItem(at: scratch.root.appending(path: "disk"))
      return names
    }
    #expect(failure { try place.list("blobs/a") } == PlaceFault.missing)
  }

  /// The hour in which the disk of this very code gave "Interrupted system call" for every folder.
  @Test func aDiskThatOnlyInterruptsIsAnError() throws {
    let (scratch, sound) = try disk()
    var place = sound
    place.names = { _ in throw FileFault(side: .place, number: EINTR) }
    #expect(failure { try place.list("sets/") } == PlaceFault.unreadable)
    #expect(failure { try place.list("blobs/a") } == PlaceFault.unreadable)
    // The window and the daemon hear it before a night is lost.
    #expect(failure { try place.stat() } == PlaceFault.unreadable)
    #expect(scratch.files("disk").count == 4)
  }

  @Test func aSignalInTheMiddleIsTriedAgainAndNotForEver() {
    var calls = 0
    let fails = { (times: Int) -> () -> Int32 in
      calls = 0
      return {
        calls += 1
        errno = EINTR
        return calls > times ? 7 : -1
      }
    }
    #expect(Files.again(fails(3)) == 7 && calls == 4)
    #expect(Files.again(fails(.max)) == -1 && calls == 21)
    calls = 0
    let refused = Files.again {
      calls += 1
      errno = EACCES
      return -1
    }
    #expect(refused == -1 && calls == 1)
  }

  /// BR-5: the daemon gets the reason, so that it never calls a file damaged that only cannot be read just now.
  @Test func theDaemonHearsWhichOfTheTwoItIs() async throws {
    let (scratch, _) = try disk()
    let memory = MemoryPlace()
    memory.save(try BackupPlace(scratch.folder("disk")))
    _ = try scratch.folder("data/backup/inbox/blobs")
    let helper = BackupNamespace(memory: memory, data: try scratch.folder("data"))
    let ask = { @Sendable (method: HelperMethod, params: JSONObject) -> String? in
      do {
        _ = try await helper.handle(method, .object(params))
        return nil
      } catch {
        guard case .string(let reason) = (error as? HelperFailure)?.details?["reason"] else {
          return "\(error)"
        }
        return reason
      }
    }
    let get: JSONObject = ["name": .string(blob)]
    try await scratch.closed("disk/\(blob)") {
      #expect(await ask(.backupGet, get) == "destination_unreadable")
    }
    try await scratch.closed("disk/sets") {
      #expect(await ask(.backupList, ["prefix": .string("sets/")]) == "destination_unreadable")
    }
    #expect(await ask(.backupGet, get) == nil)
  }

  /// BR-20: its shape may be another one, so its number is read first.
  @Test func aFirstFileFromANewerVersionSaysSo() throws {
    let (scratch, _) = try disk()
    let read = { (text: String) in
      try scratch.write("disk/format.json", text)
      return failure { try BackupFormat(in: scratch.root.appending(path: "disk")) }
    }
    #expect(try read(#"{"v":2,"keys":[1]}"#)?.code == .unsupported)
    #expect(try read(#"{"v":1}"#)?.message == "the first file of this backup is damaged")
    #expect(try read(#"{"v":1,"fingerprint":"ab"}"#) == nil)
    try scratch.closed("disk/format.json") {
      let fault = failure { try BackupFormat(in: scratch.root.appending(path: "disk")) }
      #expect(fault == PlaceFault.unreadable)
    }
  }
}

/// BR-7: a call of the system on a disk that hangs never comes back.
@Suite("backup-hanging-disk") struct HangingDiskTests {
  private let clock = TestClock()

  @Test func whoAskedGoesOnWithoutIt() async throws {
    let (disk, hangs) = (DiskLook(clock), DispatchSemaphore(value: 0))
    async let answer = Result { try await disk.ask { hangs.wait() } }
    await until { [clock] in clock.waits(DiskLook.patience) }
    clock.advance(DiskLook.patience)
    #expect(await answer.fault == PlaceFault.silent)
    hangs.signal()
    #expect(try await disk.ask { 7 } == 7)
  }

  /// The window looks every three seconds, and each look that hangs would hold one more thread.
  @Test func aGlanceIsNotRepeatedWhileOneHangs() async throws {
    let (disk, hangs) = (DiskLook(clock), DispatchSemaphore(value: 0))
    async let first = Result { try await disk.glance { hangs.wait() } }
    await until { [clock] in clock.waits(DiskLook.patience) }
    #expect(await Result { try await disk.glance { 1 } }.fault == PlaceFault.silent)
    clock.advance(DiskLook.patience)
    #expect(await first.fault == PlaceFault.silent)
    hangs.signal()
    while await Result({ try await disk.glance { 1 } }).fault != nil { await Task.yield() }
  }
}

extension Result where Failure == any Error {
  fileprivate init(_ work: () async throws -> Success) async {
    do { self = .success(try await work()) } catch { self = .failure(error) }
  }
  fileprivate var fault: HelperFailure? {
    if case .failure(let error) = self { error as? HelperFailure } else { nil }
  }
}

/// 20 MB in a file, as a disk of its own.
final class TestDisk {
  let volume: URL
  private var isIn = true

  init(in scratch: Scratch) throws {
    volume = scratch.root.appending(path: "volume", directoryHint: .isDirectory)
    let image = scratch.root.appending(path: "disk.dmg").path
    try Self.run("create", "-size", "20m", "-fs", "APFS", "-volname", "xinu-test", "-quiet", image)
    try Self.run("attach", image, "-mountpoint", volume.path, "-nobrowse", "-quiet")
  }
  func eject() {
    guard isIn else { return }
    isIn = false
    try? Self.run("detach", volume.path, "-force", "-quiet")
  }

  private static func run(_ arguments: String...) throws {
    let process = Process()
    process.executableURL = URL(filePath: "/usr/bin/hdiutil")
    process.arguments = arguments
    try process.run()
    process.waitUntilExit()
    guard process.terminationStatus == 0 else { throw HelperFailure(.toolFailed, "hdiutil") }
  }
}
