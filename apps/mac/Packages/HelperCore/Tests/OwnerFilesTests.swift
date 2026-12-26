import Darwin
import Foundation
import HelperTestSupport
import Testing
import XinuProtocol

@testable import HelperCore

/// A folder of its own for each test, by its real path.
private final class Scratch {
  let path: String
  init() throws {
    let folder = URL.forTests.appending(path: "owner-files-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    var real = [CChar](repeating: 0, count: Int(PATH_MAX))
    realpath(folder.path(percentEncoded: false), &real)
    path = String(decoding: real.prefix { $0 != 0 }.map(UInt8.init(bitPattern:)), as: UTF8.self)
  }
  deinit {
    _ = try? run("/bin/chmod", "-R", "-N", path)
    try? FileManager.default.removeItem(atPath: path)
  }
  func put(_ name: String, _ text: String) throws -> String {
    try Data(text.utf8).write(to: URL(filePath: at(name)))
    return at(name)
  }
  func at(_ name: String) -> String { "\(path)/\(name)" }
  func text(_ name: String) -> String? {
    (try? Data(contentsOf: URL(filePath: at(name)))).map { String(decoding: $0, as: UTF8.self) }
  }
}

@discardableResult
private func run(_ program: String, _ arguments: String...) throws -> String {
  let (process, pipe) = (Process(), Pipe())
  process.executableURL = URL(filePath: program)
  process.arguments = arguments
  process.standardOutput = pipe
  try process.run()
  let out = pipe.fileHandleForReading.readDataToEndOfFile()
  process.waitUntilExit()
  return String(decoding: out, as: UTF8.self)
}

private let nowhere = OwnerFiles.Cloud(isCopied: false, isShared: false)

@Suite("file-place") struct FilePlaceTests {
  /// Nothing of a service, and another account on this Mac or none.
  private func files(others: Bool, cloud: [String: OwnerFiles.Cloud] = [:]) -> OwnerFiles {
    OwnerFiles(
      cloud: { cloud[$0] ?? nowhere }, accounts: { others ? [getuid(), getuid() + 1] : [getuid()] })
  }

  @Test("the system says which folder it copies, and which is shared, for everything below it")
  func cloud() throws {
    let s = try Scratch()
    let a = try s.put("a.txt", "x")
    let copied = files(others: false, cloud: [s.path: .init(isCopied: true, isShared: false)])
    #expect(try copied.place(a) == FilePlace(copiedBy: "iCloud", shared: false, othersRead: false))
    #expect(try copied.place(s.at("new/deep/b.txt")).copiedBy == "iCloud", "it is not there yet")
    let shared = files(others: false, cloud: [s.path: .init(isCopied: true, isShared: true)])
    #expect(try shared.place(a).shared)
    #expect(try files(others: false).place(a) == FilePlace(shared: false, othersRead: false))
  }

  @Test("what the system does not say is an error, never a no")
  func silent() throws {
    let s = try Scratch()
    let silent = OwnerFiles(
      cloud: { _ in throw CocoaError(.fileReadUnknown) }, accounts: { [] })
    #expect(throws: CocoaError.self) { try silent.place(s.path) }
    for path in ["a.txt", "", "/a/../b", "/a//b", "/a/\0"] {
      #expect(code { try files(others: false).place(path) } == .invalidArgument, "\(path)")
    }
  }

  @Test("the real system knows of no service for a folder of ours")
  func system() throws {
    let s = try Scratch()
    let cloud = try OwnerFiles.askSystem(s.path)
    #expect(!cloud.isCopied && !cloud.isShared)
  }

  @Test("another account reads what the rights of every folder on the way let it read")
  func accounts() throws {
    // The folder for temporary files is closed to others, so the way is judged from a folder that all come through.
    let shared = "/Users/Shared/owner-files-\(UUID().uuidString)"
    try FileManager.default.createDirectory(atPath: shared, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(atPath: shared) }
    let file = "\(shared)/a.txt"
    try Data("x".utf8).write(to: URL(filePath: file))
    chmod(shared, 0o755)
    chmod(file, 0o644)
    #expect(try files(others: true).place(file).othersRead)
    #expect(try !files(others: false).place(file).othersRead, "there is nobody else")
    // The list says nothing of how an account logs in: one for sharing alone has no shell, and it reads.
    for (accounts, isRead): ([uid_t], Bool) in [
      ([getuid(), 700], true), ([getuid(), 0, 89, 500], false),
      ([getuid(), uid_t(bitPattern: -2)], false), ([], false),
    ] {
      let files = OwnerFiles(cloud: { _ in nowhere }, accounts: { accounts })
      #expect(try files.place(file).othersRead == isRead, "\(accounts)")
    }
    #expect(OwnerFiles.everyAccount().contains(getuid()))
    chmod(file, 0o600)
    #expect(try !files(others: true).place(file).othersRead)
    // Files here begin with the group of the system.
    #expect(chown(file, getuid(), 20) == 0)
    chmod(file, 0o640)
    #expect(try files(others: true).place(file).othersRead, "people of this Mac share a group")
    chmod(shared, 0o700)
    #expect(try !files(others: true).place(file).othersRead, "the folder is closed")
    chmod(file, 0o600)
    try run("/bin/chmod", "+a", "group:everyone deny delete", file)
    #expect(try !files(others: true).place(file).othersRead)
    try run("/bin/chmod", "+a", "group:everyone allow read", file)
    #expect(try files(others: true).place(file).othersRead, "an entry lets them in")
  }
}

@Suite("file-publish") struct FilePublishTests {
  private let files = OwnerFiles(cloud: { _ in nowhere }, accounts: { [] })
  private func publish(_ s: Scratch, _ path: String = "a.txt", replaces: Bool = true) throws {
    try files.publish(
      .init(path: s.at(path), temporary: s.at(".a.new"), replaces: replaces))
  }

  @Test("the two change places, so what stood there is kept")
  func exchange() throws {
    let s = try Scratch()
    _ = try (s.put("a.txt", "saved a moment ago"), s.put(".a.new", "new"))
    try publish(s)
    #expect(s.text("a.txt") == "new" && s.text(".a.new") == "saved a moment ago")
    try publish(s)
    #expect(s.text("a.txt") == "saved a moment ago" && s.text(".a.new") == "new", "and back")
  }

  @Test("tags and access rules go with the name, there and back (F7)")
  func carried() throws {
    let s = try Scratch()
    let (a, new) = (try s.put("a.txt", "old"), try s.put(".a.new", "new"))
    let tag = "com.apple.metadata:_kMDItemUserTags"
    #expect(setxattr(a, tag, "red", 3, 0, 0) == 0)
    try run("/bin/chmod", "+a", "group:everyone deny append", a)
    let rules = { (path: String) in
      try run("/bin/ls", "-le", path).split(separator: "\n").dropFirst().joined()
    }
    let before = try rules(a)
    #expect(before.contains("deny append"))
    for _ in 0..<2 {
      try publish(s)
      #expect(getxattr(a, tag, nil, 0, 0, 0) == 3 && getxattr(new, tag, nil, 0, 0, 0) == 3)
      #expect(try rules(a) == before)
    }
  }

  @Test("a file that may not be deleted stays as it is, and the one beside it can go")
  func kept() throws {
    let s = try Scratch()
    let (a, new) = (try s.put("a.txt", "old"), try s.put(".a.new", "new"))
    try run("/bin/chmod", "+a", "group:everyone deny delete", a)
    #expect(code { try publish(s) } == .permissionMissing)
    #expect(s.text("a.txt") == "old" && s.text(".a.new") == "new")
    #expect(unlink(new) == 0)
    #expect(try run("/bin/ls", "-le", a).contains("deny delete"), "its own rule stays")
  }

  @Test("a new file takes no name that something has")
  func taken() throws {
    let s = try Scratch()
    _ = try (s.put("a.txt", "of the owner"), s.put(".a.new", "new"))
    #expect(code { try publish(s, replaces: false) } == .conflict)
    #expect(s.text("a.txt") == "of the owner")
    try FileManager.default.removeItem(atPath: s.at("a.txt"))
    try publish(s, replaces: false)
    #expect(s.text("a.txt") == "new" && s.text(".a.new") == nil)
  }

  @Test("only two plain files of one folder, and no link on the way")
  func refused() throws {
    let s = try Scratch()
    _ = try s.put(".a.new", "new")
    #expect(code { try publish(s) } == .notFound)
    try FileManager.default.createDirectory(atPath: s.at("in"), withIntermediateDirectories: false)
    #expect(code { try publish(s, "in") } == .invalidArgument)
    _ = try s.put("in/a.txt", "x")
    #expect(code { try publish(s, "in/a.txt") } == .invalidArgument)
    symlink(s.at("in/a.txt"), s.at("a.txt"))
    #expect(code { try publish(s) } == .invalidArgument)
    symlink(s.path, s.at("way"))
    _ = try s.put("b.txt", "x")
    let through = FilePublishParams(
      path: s.at("way/b.txt"), temporary: s.at("way/.a.new"), replaces: true)
    #expect(code { try files.publish(through) } != nil)
    #expect(s.text("b.txt") == "x")
  }

  @Test("the daemon asks through the channel, with no switch")
  func service() async throws {
    let s = try Scratch()
    _ = try (s.put("a.txt", "old"), s.put(".a.new", "new"))
    let host = try TestHost()
    let wire = Wire(host.service)
    try await wire.greet()
    let place = try await wire.call("system.file_place", .object(["path": .string(s.at("a.txt"))]))
    #expect(place.object("result")["shared"] == .bool(false))
    let done = try await wire.call(
      "system.file_publish",
      .object([
        "path": .string(s.at("a.txt")), "temporary": .string(s.at(".a.new")),
        "replaces": .bool(true),
      ]))
    #expect(done.object("result")["ok"] == .bool(true) && s.text("a.txt") == "new")
    await wire.close()
  }
}
