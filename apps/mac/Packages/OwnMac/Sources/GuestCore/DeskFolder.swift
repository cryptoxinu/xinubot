import CryptoKit
import Darwin
import Foundation
import MacCore

/// `~/Xinu`, the one folder of the guest through which files come and go (L60, rule 30). No link is followed.
public struct DeskFolder: Sendable {
  static let mostFiles = 1000
  let place: URL
  /// Where a file lies while it comes, on the same disk and out of sight.
  let halfway: URL

  public init(home: URL = FileManager.default.homeDirectoryForCurrentUser) {
    place = home.appending(path: "Xinu", directoryHint: .isDirectory)
    halfway = home.appending(path: "Library/Caches/xinu.guest", directoryHint: .isDirectory)
  }

  /// What a helper before this one left unfinished goes.
  public func prepare() {
    let files = FileManager.default
    try? files.removeItem(at: halfway)
    for one in [place, halfway] {
      try? files.createDirectory(at: one, withIntermediateDirectories: true)
    }
  }

  func list() throws(DeskFault) -> [InsideFile] {
    let folder = try open(place)
    guard let all = fdopendir(folder) else {
      close(folder)
      throw .failed
    }
    defer { closedir(all) }
    var found: [InsideFile] = []
    while found.count < Self.mostFiles, let entry = readdir(all) {
      let name = withUnsafeBytes(of: entry.pointee.d_name) {
        String(validating: $0.prefix { $0 != 0 }, as: UTF8.self)
      }
      guard let name, name != ".", name != ".." else { continue }
      var about = stat()
      guard fstatat(folder, name, &about, AT_SYMLINK_NOFOLLOW) == 0 else { continue }
      let kind: InsideFile.Kind =
        switch about.st_mode & S_IFMT {
        case S_IFREG: .file
        case S_IFDIR: .folder
        case S_IFLNK: .link
        default: .other
        }
      found.append(InsideFile(name: name, kind: kind, bytes: Int(about.st_size)))
    }
    return found
  }

  func read(_ name: String) throws(DeskFault) -> DeskReading {
    guard Self.isPlain(name) else { throw .invalid }
    let folder = try open(place)
    defer { close(folder) }
    // Something that is no file could make the open wait forever.
    let file = openat(folder, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
    guard file >= 0 else { throw errno == ENOENT ? .notFound : .invalid }
    var about = stat()
    guard fstat(file, &about) == 0, about.st_mode & S_IFMT == S_IFREG else {
      close(file)
      throw .invalid
    }
    return DeskReading(file)
  }

  func lay(_ name: String, bytes: Int, sha256: String) throws(DeskFault) -> DeskLaying {
    guard Self.isPlain(name), bytes >= 0 else { throw .invalid }
    let folder = try open(place)
    var about = stat()
    guard fstatat(folder, name, &about, AT_SYMLINK_NOFOLLOW) != 0 else {
      close(folder)
      throw .conflict
    }
    let half = halfway.appending(path: UUID().uuidString).path(percentEncoded: false)
    let file = Darwin.open(half, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o644)
    guard file >= 0 else {
      close(folder)
      throw .failed
    }
    return DeskLaying(
      file: file, at: half, folder: folder, name: name, bytes: bytes, sha256: sha256)
  }

  private func open(_ folder: URL) throws(DeskFault) -> Int32 {
    let end = Darwin.open(
      folder.path(percentEncoded: false), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
    guard end >= 0 else { throw .failed }
    return end
  }

  private static func isPlain(_ name: String) -> Bool {
    !name.isEmpty && name != "." && name != ".." && name.utf8.count <= 1024
      && !name.utf8.contains { $0 == 0 || $0 == UInt8(ascii: "/") }
  }
}

/// A file on its way out. It belongs to one connection.
final class DeskReading {
  private let file: Int32
  init(_ file: Int32) { self.file = file }
  deinit { close(file) }

  func next() throws(DeskFault) -> InsideSays {
    var bytes = Data(count: InsideSays.largestPiece)
    var count = 0
    while count < bytes.count {
      let got = bytes.withUnsafeMutableBytes {
        Darwin.read(file, $0.baseAddress! + count, $0.count - count)
      }
      if got < 0 && errno == EINTR { continue }
      guard got >= 0 else { throw .failed }
      if got == 0 { return .piece(bytes.prefix(count), isLast: true) }
      count += got
    }
    return .piece(bytes, isLast: false)
  }
}

/// A file on its way in. It has its name only once all of it is there, and before that nothing of it stays.
final class DeskLaying {
  private let file: Int32
  private let half: String
  private let folder: Int32
  private let name: String
  private let bytes: Int
  private let sha256: String
  private var count = 0
  private var digest = SHA256()

  init(file: Int32, at half: String, folder: Int32, name: String, bytes: Int, sha256: String) {
    self.file = file
    self.half = half
    self.folder = folder
    self.name = name
    self.bytes = bytes
    self.sha256 = sha256
  }
  deinit {
    unlink(half)
    close(file)
    close(folder)
  }

  func take(_ piece: Data, isLast: Bool) throws(DeskFault) {
    count += piece.count
    guard count <= bytes else { throw .invalid }
    guard Wire.send(piece, to: file) else { throw .failed }
    digest.update(data: piece)
    guard isLast else { return }
    let sum = digest.finalize().map { ($0 < 16 ? "0" : "") + String($0, radix: 16) }.joined()
    guard count == bytes, sum == sha256 else { throw .invalid }
    guard renameatx_np(AT_FDCWD, half, folder, name, UInt32(RENAME_EXCL)) == 0 else {
      throw errno == EEXIST ? .conflict : .failed
    }
  }
}
