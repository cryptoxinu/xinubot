import CryptoKit
import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// The places of the builds: the app itself, and two in the folder of root on the same volume. What gets ready or is kept
/// never lies in the Applications folder, where every program of an administrator may write.
public struct BuildFiles: Sendable {
  public enum Place: Sendable { case app, staged, other }

  let app: URL
  /// A folder of root alone, for the copy of the image and the builds that are not in place.
  let work: URL
  /// Who a build belongs to. Another than root is for tests.
  let owner: uid_t
  let commands: any CommandRunner
  /// For tests: how much is free.
  var free: (@Sendable () -> Int)?
  /// For tests, in which a folder does not come onto the disk after a build has changed its place.
  var onFlush: @Sendable (URL) throws -> Void = { _ in }

  public init(app: URL, work: URL, owner: uid_t = 0, commands: any CommandRunner) {
    self.app = app
    self.work = work
    self.owner = owner
    self.commands = commands
  }

  var image: URL { work.appending(path: "image.dmg") }
  private var mount: URL { work.appending(path: "mount") }

  func url(_ place: Place) -> URL {
    switch place {
    case .app: app
    case .staged: work.appending(path: "staged.app")
    case .other: work.appending(path: "other.app")
    }
  }

  func version(_ place: Place) -> String? {
    text("CFBundleShortVersionString", of: url(place))
  }
  func its(_ place: Place) -> UInt64? { mark(of: url(place)) }
  /// A build changes its place in one step only within one volume.
  var isOneVolume: Bool {
    volume(app.deletingLastPathComponent()).map { $0 == volume(work) } ?? false
  }

  func freeBytes() -> Int? {
    if let free { return free() }
    var facts = statfs()
    guard statfs(path(app.deletingLastPathComponent()), &facts) == 0 else { return nil }
    return Int(clamping: facts.f_bavail) * Int(facts.f_bsize)
  }

  func remove(_ place: Place) throws {
    let at = url(place)
    guard exists(at) else { return }
    try FileManager.default.removeItem(at: at)
    try flush(at.deletingLastPathComponent())
  }

  func move(_ from: Place, to: Place) throws {
    guard rename(path(url(from)), path(url(to))) == 0 else { throw here() }
    try settled()
  }

  /// Into the empty place of the app, and never over one that lies there after all.
  func fill(from: Place) throws {
    guard renamex_np(path(url(from)), path(app), UInt32(RENAME_EXCL)) == 0 else { throw here() }
    try settled()
  }

  /// Both change places in one step, so there is no moment without an app.
  func swap(_ a: Place, _ b: Place) throws {
    guard renamex_np(path(url(a)), path(url(b)), UInt32(RENAME_SWAP)) == 0 else { throw here() }
    try settled()
  }
  private func settled() throws {
    for folder in [app.deletingLastPathComponent(), work] {
      try onFlush(folder)
      try flush(folder)
    }
  }

  /// A copy that nobody else can change any more, with the size and the digest that were signed for.
  func copyImage(_ from: FileHandle, _ r: ReleaseEntry) throws {
    removeImage()
    let to = open(path(image), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard to >= 0 else { throw here() }
    let copy = FileHandle(fileDescriptor: to, closeOnDealloc: true)
    var (hash, size) = (SHA256(), 0)
    while let bytes = try from.read(upToCount: 1 << 20), !bytes.isEmpty {
      size += bytes.count
      guard size <= r.size else { throw PlaceFault.wrongDigest }
      hash.update(data: bytes)
      try copy.write(contentsOf: bytes)
    }
    let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
    guard size == r.size, digest == r.sha256 else { throw PlaceFault.wrongDigest }
    try copy.close()
  }
  func removeImage() { try? FileManager.default.removeItem(at: image) }

  /// Lays the app of the image ready. Only its owner may change it, as after an install by hand.
  func unpack() async throws {
    await detach()
    try? FileManager.default.removeItem(at: mount)
    try FileManager.default.createDirectory(
      at: mount, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
    try await run(
      "/usr/bin/hdiutil", "attach", "-quiet", "-readonly", "-nobrowse", "-noautoopen",
      "-mountpoint",
      path(mount), path(image), or: .badSignature)
    let from = mount.appending(path: app.lastPathComponent)
    do {
      guard isFolder(from) else { throw PlaceFault.badSignature }
      let to = path(url(.staged))
      try await run("/usr/bin/ditto", path(from), to, or: .notPlaced)
      try await run(
        "/usr/sbin/chown", "-RhP", "\(owner):\(owner == 0 ? 0 : getgid())", to, or: .notPlaced)
      try await run("/bin/chmod", "-RPN", to, or: .notPlaced)
      try await run("/bin/chmod", "-RP", "go-w", to, or: .notPlaced)
    } catch {
      await detach()
      throw error
    }
    await detach()
  }
  /// False: the image is still open there, and nobody can take its folder away.
  @discardableResult func detach() async -> Bool {
    guard exists(mount) else { return true }
    _ = await commands.run("/usr/bin/hdiutil", ["detach", "-quiet", "-force", path(mount)])
    try? FileManager.default.removeItem(at: mount)
    return !exists(mount)
  }
  var isAttached: Bool { exists(mount) }

  /// Everything that was written is on the disk itself.
  func settle() throws {
    let folder = open(path(app.deletingLastPathComponent()), O_RDONLY | O_CLOEXEC)
    guard folder >= 0 else { throw here() }
    defer { close(folder) }
    guard fsync_volume_np(folder, Int32(SYNC_VOLUME_FULLSYNC | SYNC_VOLUME_WAIT)) == 0 else {
      throw here()
    }
  }

  /// What went wrong here, in the words of an update.
  func fault(_ error: any Error) -> PlaceFault {
    isFull(error) || (freeBytes() ?? .max) < 50_000_000 ? .diskLow : .notPlaced
  }

  private func run(_ words: String..., or fault: PlaceFault) async throws {
    guard await commands.run(words[0], Array(words.dropFirst()))?.status == 0 else {
      throw (freeBytes() ?? .max) < 50_000_000 ? .diskLow : fault
    }
  }
  private func here() -> POSIXError { POSIXError(.init(rawValue: errno) ?? .EIO) }
}

func path(_ url: URL) -> String {
  let path = url.path(percentEncoded: false)
  return path.count > 1 && path.hasSuffix("/") ? String(path.dropLast()) : path
}
private func facts(_ url: URL) -> stat? {
  var facts = stat()
  return lstat(path(url), &facts) == 0 ? facts : nil
}
private func kind(_ url: URL) -> mode_t? { facts(url).map { $0.st_mode & S_IFMT } }
private func volume(_ url: URL) -> dev_t? { facts(url)?.st_dev }
/// The number of a folder. It keeps it where it is moved to, and no other one on the volume ever gets it.
func mark(of url: URL) -> UInt64? { facts(url)?.st_ino }
func exists(_ url: URL) -> Bool { kind(url) != nil }
func isFolder(_ url: URL) -> Bool { kind(url) == S_IFDIR }

/// One line of the Info.plist of an app. It is read anew each time, as `Bundle` keeps what it has read.
func text(_ key: String, of app: URL) -> String? {
  guard let data = try? Data(contentsOf: app.appending(path: "Contents/Info.plist")),
    let info = try? PropertyListSerialization.propertyList(from: data, format: nil)
      as? [String: Any]
  else { return nil }
  return info[key] as? String
}
