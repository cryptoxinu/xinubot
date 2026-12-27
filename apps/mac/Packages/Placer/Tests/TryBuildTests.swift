import Foundation
import HelperCore
import Synchronization
import Testing
import XinuProtocol

@testable import Placer

/// The app of a release that is only tried (R-569), in a folder of the user beside the app that runs.
@Suite(.timeLimit(.minutes(5))) struct TryBuildTests {
  private func bench(_ site: Site) -> TryBuild {
    var files = BuildFiles(
      app: site.app, work: site.work, owner: getuid(), commands: site.commands)
    files.free = { site.free.withLock { $0 } }
    return TryBuild(files: files, check: site.check)
  }
  private func lay(_ build: TryBuild, _ site: Site, _ release: ReleaseEntry? = nil) async throws {
    try await build.lay(
      release ?? site.release, image: FileHandle(forReadingFrom: site.image))
  }
  private func left(_ site: Site) throws -> [String] {
    try FileManager.default.contentsOfDirectory(atPath: path(site.work)).sorted()
  }

  @Test func itLiesReadyAndTheAppThatRunsStaysWhereItIs() async throws {
    let site = try Site()
    try await lay(bench(site), site)
    #expect(try left(site) == ["staged.app"])
    #expect(program(site.work.appending(path: "staged.app")) == "1.1.0")
    #expect(program(site.app) == "1.0.0")
    #expect(site.starter.count == 0)
  }

  /// As long as the image is open there the daemon cannot take the folder away, so nobody stops trying after once.
  @Test func anImageThatIsHeldIsClosedOnceItIsLetGo() async throws {
    let site = try Site()
    let mount = site.work.appending(path: "mount")
    let may = { @Sendable (rights: Int) in
      try FileManager.default.setAttributes([.posixPermissions: rights], ofItemAtPath: path(mount))
    }
    try FileManager.default.createDirectory(at: mount, withIntermediateDirectories: true)
    try Data("x".utf8).write(to: mount.appending(path: "held"))
    try may(0o500)
    let waits = Mutex<[Duration]>([])
    let build = TryBuild(
      files: BuildFiles(app: site.app, work: site.work, owner: getuid(), commands: site.commands),
      check: site.check
    ) { wait in
      let count = waits.withLock { all in
        all.append(wait)
        return all.count
      }
      if count == 3 { try may(0o700) }
    }
    await build.tidy()
    #expect(waits.withLock { $0 } == [.seconds(1), .seconds(2), .seconds(4)])
    #expect(try left(site).isEmpty)
  }

  @Test func whatIsNotOursLeavesNothingToStart() async throws {
    let site = try Site()
    let build = bench(site)
    site.check.image.withLock { $0 = .badSignature }
    #expect(await fault { try await lay(build, site) } == .badSignature)
    #expect(try left(site).isEmpty)
    site.check.image.withLock { $0 = nil }
    site.check.app.withLock { $0 = .notNewer }
    #expect(await fault { try await lay(build, site) } == .notNewer)
    #expect(try left(site).isEmpty)
    site.check.app.withLock { $0 = nil }
    var other = site.release
    other.sha256 = String(repeating: "e", count: 64)
    #expect(await fault { try await lay(build, site, other) } == .wrongDigest)
    #expect(try left(site).isEmpty)
    site.free.withLock { $0 = 900_000_000 }
    #expect(await fault { try await lay(build, site) } == .diskLow)
    #expect(try left(site).isEmpty)
  }
}
