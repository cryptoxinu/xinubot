import CryptoKit
import Darwin
import Foundation
import HelperCore
import MacCore
import Synchronization

/// Makes the read-only disk from which the guest takes our helper (L60, rules 6 and 23): out of the program and the scripts
/// that lie in the signed app, once for each build. Its name is the digest of what is on it.
public struct GuestKit: Sendable {
  /// `xinu-guest` in the app.
  let program: URL
  /// `GuestKit` in the app.
  let scripts: URL
  /// Checked before it is read, as root in the guest runs it.
  let isOurs: @Sendable () -> Bool
  let temporary: URL
  let commands: any CommandRunner
  private let made = Made()

  /// The disk that this Xinu Host has made itself, with the digest of the whole file.
  private final class Made: Sendable {
    let disk = Mutex<(place: URL, digest: SHA256.Digest)?>(nil)
  }

  static let files = [
    HelperKit.installer, "install.sh", "xinu.guest.plist", "xinu.guest.desk.plist",
  ]
  private static let prefix = ".kit-"

  public init(
    program: URL, scripts: URL, isOurs: @escaping @Sendable () -> Bool, temporary: URL,
    commands: any CommandRunner = SystemCommands(patience: 60)
  ) {
    self.program = program
    self.scripts = scripts
    self.isOurs = isOurs
    self.temporary = temporary
    self.commands = commands
  }

  /// In the folder of the guests. Nil: it could not be made.
  public func disk(in vm: URL) async -> URL? {
    guard isOurs(), let parts = try? read() else { return nil }
    let digest = parts.reduce(into: SHA256()) { sum, part in
      sum.update(data: Data("\(part.name) \(part.data.count)\n".utf8))
      sum.update(data: part.data)
    }.finalize().prefix(8).map { String(format: "%02x", $0) }.joined()
    let name = "\(Self.prefix)\(digest).cdr"
    let place = vm.appending(path: name)
    // The name says what should be on it, and only the file itself what is: one that nobody here has made is made anew.
    if !isMade(place) {
      guard await make(parts, place), let digest = Self.digest(of: place) else { return nil }
      made.disk.withLock { $0 = (place, digest) }
    }
    // Of earlier builds. No guest runs while somebody asks for this.
    let names = (try? FileManager.default.contentsOfDirectory(atPath: Disk.path(vm))) ?? []
    for old in names where old.hasPrefix(Self.prefix) && old != name {
      try? FileManager.default.removeItem(at: vm.appending(path: old))
    }
    return place
  }

  private func isMade(_ place: URL) -> Bool {
    guard let known = made.disk.withLock({ $0 }), known.place == place else { return false }
    return Self.digest(of: place) == known.digest
  }
  private static func digest(of file: URL) -> SHA256.Digest? {
    (try? Data(contentsOf: file)).map { SHA256.hash(data: $0) }
  }

  private struct Part {
    let name: String
    let data: Data
  }
  private func read() throws -> [Part] {
    try [Part(name: HelperKit.program, data: Data(contentsOf: program))]
      + Self.files.map { Part(name: $0, data: try Data(contentsOf: scripts.appending(path: $0))) }
  }

  private func make(_ parts: [Part], _ place: URL) async -> Bool {
    let work = temporary.appending(path: "kit-\(UUID().uuidString)", directoryHint: .isDirectory)
    defer { try? FileManager.default.removeItem(at: work) }
    let root = work.appending(path: "root", directoryHint: .isDirectory)
    let inner = root.appending(path: HelperKit.folder, directoryHint: .isDirectory)
    do {
      try FileManager.default.createDirectory(
        at: inner, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
      for part in parts {
        let isInstaller = part.name == HelperKit.installer
        let file = (isInstaller ? root : inner).appending(path: part.name)
        guard
          FileManager.default.createFile(
            atPath: Disk.path(file), contents: part.data,
            attributes: [
              .posixPermissions: isInstaller || part.name == HelperKit.program ? 0o755 : 0o644
            ])
        else { return false }
      }
    } catch { return false }
    // The framework reads a plain image alone, and this is the one that macOS makes read-only by itself.
    let made = work.appending(path: "kit.cdr")
    let result = await commands.run(
      "/usr/bin/hdiutil",
      [
        "create", "-quiet", "-volname", HelperKit.volume, "-srcfolder", Disk.path(root), "-fs",
        "HFS+", "-format", "UDTO", Disk.path(work.appending(path: "kit")),
      ])
    guard result?.status == 0 else { return false }
    // The folder of the guests may lie on another volume, so it is copied beside its place first.
    let beside = place.deletingLastPathComponent()
      .appending(path: "\(Self.prefix)\(UUID().uuidString)")
    do {
      try FileManager.default.copyItem(at: made, to: beside)
    } catch {
      try? FileManager.default.removeItem(at: beside)
      return false
    }
    guard rename(Disk.path(beside), Disk.path(place)) == 0 else {
      try? FileManager.default.removeItem(at: beside)
      return false
    }
    return true
  }
}
