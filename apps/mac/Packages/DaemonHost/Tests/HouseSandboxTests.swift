import Foundation
import HelperCore
import Testing

@testable import DaemonHost

/// The sandbox of `xinu-house` with common programs in its place. `spikes/E25/sandbox.ts` tries it with Node itself.
@Suite("house.sandbox") struct HouseSandboxTests {
  private let scratch: Scratch
  private let house: URL

  init() throws {
    scratch = try Scratch()
    house = scratch.url.appending(path: "house")
    try FileManager.default.createDirectory(at: house, withIntermediateDirectories: true)
  }
  private func path(_ url: URL) -> String { url.path(percentEncoded: false) }

  private func inside(_ program: String, _ arguments: [String]) async throws -> CommandResult {
    let profile = try HouseSandbox.profile(
      program: program, script: program, data: scratch.url)
    let plan = LaunchPlan(house: [program], profile: profile, data: scratch.url)
    return try #require(await SystemCommands().run(plan.program, plan.arguments + arguments))
  }
  private func outside(_ program: String, _ arguments: [String]) async throws -> CommandResult {
    try #require(await SystemCommands().run(program, arguments))
  }
  /// Whether it succeeds inside, and outside as the control.
  private func tries(_ program: String, _ arguments: [String]) async throws -> [Bool] {
    let first = try await inside(program, arguments).status == 0
    return [first, try await outside(program, arguments).status == 0]
  }

  @Test func itsFolderIsOpenAndNoOther() async throws {
    try scratch.write("letter.txt", "Dear")
    try scratch.write("house/keys", "ours")
    let letter = path(scratch.url.appending(path: "letter.txt"))
    #expect(try await tries("/bin/cat", [path(house.appending(path: "keys"))]) == [true, true])
    #expect(
      try await tries("/usr/bin/touch", [path(house.appending(path: "new"))]) == [true, true])
    #expect(try await tries("/bin/cat", [letter]) == [false, true])
    #expect(try await tries("/bin/ls", [NSHomeDirectory()]) == [false, true])
    #expect(
      try await tries("/usr/bin/touch", [path(scratch.url.appending(path: "x"))]) == [false, true])
    #expect(try await tries("/bin/sh", ["-c", "/usr/bin/true"]) == [false, true])
  }

  /// A link in its place would open another folder to the next one that starts.
  @Test func theFolderItselfStaysWhereItIs() async throws {
    let (folder, away) = (path(house), path(house.appending(path: "away")))
    #expect(try await inside("/bin/rmdir", [folder]).status != 0)
    #expect(try await inside("/bin/mv", [folder, folder + ".old"]).status != 0)
    #expect(try await inside("/bin/mv", [folder, away]).status != 0)
    #expect(try await inside("/bin/ln", ["-s", "/", folder + ".new"]).status != 0)
    #expect(FileManager.default.fileExists(atPath: folder))
    // What lies in it may go and come.
    #expect(try await inside("/bin/mkdir", [away]).status == 0)
    #expect(try await inside("/bin/rmdir", [away]).status == 0)
    #expect(try await outside("/bin/rmdir", [folder]).status == 0, "the control")
    // Gone, it is not made from inside.
    let plan = LaunchPlan(house: ["/bin/mkdir"], profile: try profile(), data: scratch.url)
    try FileManager.default.removeItem(at: house)
    let made = await SystemCommands().run(plan.program, plan.arguments + [folder])
    #expect(try #require(made).status != 0)
    #expect(!FileManager.default.fileExists(atPath: folder))
  }
  private func profile() throws -> String {
    try HouseSandbox.profile(program: "/bin/mkdir", script: "/bin/mkdir", data: scratch.url)
  }

  @Test func onlyARealFolderOfThisAccountIsOpened() throws {
    let manager = FileManager.default
    try manager.removeItem(at: house)
    // Made when it is not there, for this account alone.
    #expect(try profile().contains("/house\""))
    let mode = try manager.attributesOfItem(atPath: path(house))[.posixPermissions] as? Int
    #expect(mode == 0o700)
    try manager.removeItem(at: house)
    let elsewhere = scratch.url.appending(path: "elsewhere")
    try manager.createDirectory(at: elsewhere, withIntermediateDirectories: true)
    try manager.createSymbolicLink(at: house, withDestinationURL: elsewhere)
    #expect(throws: HelperFailure.self) { try profile() }
    try manager.removeItem(at: house)
    try scratch.write("house", "a file")
    #expect(throws: HelperFailure.self) { try profile() }
    // The data folder may be reached through a link.
    try manager.removeItem(at: house)
    let way = scratch.url.appending(path: "way")
    try manager.createSymbolicLink(at: way, withDestinationURL: elsewhere)
    let open = try HouseSandbox.folder(in: way)
    #expect(open.hasSuffix("/elsewhere/house"))
    // And never made itself.
    #expect(throws: HelperFailure.self) {
      try HouseSandbox.folder(in: scratch.url.appending(path: "gone"))
    }
  }

  @Test func noFileOfItsFolderBecomesAProgram() async throws {
    try scratch.write("house/a", "x")
    let file = path(house.appending(path: "a"))
    func mode() throws -> Int {
      let all = try FileManager.default.attributesOfItem(atPath: file)
      return try #require(all[.posixPermissions] as? Int)
    }
    let before = try mode()
    for asked in ["4755", "755"] {
      #expect(try await inside("/bin/chmod", [asked, file]).status != 0, "\(asked)")
      #expect(try mode() == before, "\(asked)")
    }
    #expect(try await outside("/bin/chmod", ["4755", file]).status == 0 && mode() == 0o4755)
  }

  @Test func theSerialNumberOfThisMacStaysUnknown() async throws {
    let name = "IOPlatformSerialNumber"
    let words = ["-r", "-d", "1", "-c", "IOPlatformExpertDevice"]
    #expect(try await outside("/usr/sbin/ioreg", words).output.contains(name), "the control")
    #expect(try await !inside("/usr/sbin/ioreg", words).output.contains(name))
  }
}
