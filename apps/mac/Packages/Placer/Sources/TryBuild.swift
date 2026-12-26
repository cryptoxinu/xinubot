import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// Takes the app out of a release that the owner only tries (R-569), in the data folder and as its user. It is checked as
/// one that is put in place, and nothing here can put it there: a second daemon starts from it, in a sandbox.
public actor TryBuild: TryLaying {
  private let files: BuildFiles
  private let check: any BuildChecking
  private var isBusy = false

  init(files: BuildFiles, check: any BuildChecking) {
    self.files = files
    self.check = check
  }
  /// `app`: the build that runs. `folder`: `try/build` in the data folder.
  public init(app: URL, folder: URL, check: any BuildChecking, commands: any CommandRunner) {
    self.init(
      files: BuildFiles(app: app, work: folder, owner: getuid(), commands: commands), check: check)
  }

  /// An image that was still open when Xinu Host ended keeps the daemon from taking the folder away.
  public func tidy() async {
    if !isBusy { await files.detach() }
  }

  public func lay(_ release: ReleaseEntry, image: FileHandle) async throws {
    guard !isBusy else { throw PlaceFault.running }
    isBusy = true
    defer { isBusy = false }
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
