import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Takes the app out of a release that the owner only tries (R-569), in the data folder and as its user. It is checked as
/// one that is put in place, and nothing here can put it there: a second daemon starts from it, in a sandbox.
public actor TryBuild: TryLaying {
  private let files: BuildFiles
  private let check: any BuildChecking
  private let rest: @Sendable (Duration) async throws -> Void
  private var isBusy = false
  private var isTidying = false

  /// `rest`: for tests, which do not wait.
  init(
    files: BuildFiles, check: any BuildChecking,
    rest: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
  ) {
    self.files = files
    self.check = check
    self.rest = rest
  }
  /// `app`: the build that runs. `folder`: `try/build` in the data folder.
  public init(app: URL, folder: URL, check: any BuildChecking, commands: any CommandRunner) {
    self.init(
      files: BuildFiles(app: app, work: folder, owner: getuid(), commands: commands), check: check)
  }

  /// An image that is still open keeps the daemon from taking the folder away, such as one that was open when Xinu Host
  /// ended. A program that reads in it can hold it for a while, so this goes on until it is closed.
  public func tidy() async {
    guard !isTidying else { return }
    isTidying = true
    defer { isTidying = false }
    var wait = 1
    while !isBusy, await !files.detach() {
      guard (try? await rest(.seconds(wait))) != nil else { return }
      wait = min(wait * 2, 60)
    }
  }

  public func lay(_ release: ReleaseEntry, image: FileHandle) async throws {
    guard !isBusy else { throw PlaceFault.running }
    isBusy = true
    defer {
      isBusy = false
      if files.isAttached { Task { await tidy() } }
    }
    do {
      // Room for the copy of the image and for the app in it, which is not packed.
      guard files.freeBytes() ?? .max > release.size * 4 + Placer.floor else {
        throw PlaceFault.diskLow
      }
      try files.remove(.staged)
      defer { files.removeImage() }
      try files.copyImage(image, release)
      try await check.image(files.image)
      try await files.unpack()
      try await check.app(files.url(.staged), release, over: files.url(.app))
    } catch {
      try? files.remove(.staged)
      throw error as? PlaceFault ?? files.fault(error)
    }
  }
}
