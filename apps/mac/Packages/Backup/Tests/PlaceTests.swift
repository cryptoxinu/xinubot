import Foundation
import HelperCore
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
    #expect(place.folder() != nil)
    let folder = FolderPlace(root: place.folder(), data: try scratch.folder("data"))
    #expect(folder.stat().present)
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
    #expect(place.folder() == nil)
    #expect(failure { try folder.put("format.json", from: small) } == PlaceFault.missing)
    #expect(failure { try folder.list("") } == PlaceFault.missing)
    #expect(!folder.stat().present)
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
