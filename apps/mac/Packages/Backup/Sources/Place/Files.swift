import CryptoKit
import Darwin
import Foundation
import HelperCore
import XinuProtocol

/// A call of the system that failed, and on which side.
struct FileFault: Error, Equatable {
  enum Side { case place, data }
  let side: Side
  let number: Int32
}

/// A file that closes itself.
struct OpenFile: ~Copyable {
  let descriptor: Int32
  let side: FileFault.Side

  init(_ url: URL, _ flags: Int32, _ side: FileFault.Side) throws(FileFault) {
    descriptor = open(url.path(percentEncoded: false), flags | O_CLOEXEC, 0o600)
    self.side = side
    guard descriptor >= 0 else { throw FileFault(side: side, number: errno) }
  }
  deinit { if descriptor >= 0 { close(descriptor) } }

  /// Down to the disk itself, where the disk can say so.
  func sync() throws(FileFault) {
    guard fcntl(descriptor, F_FULLFSYNC) != 0 else { return }
    guard fsync(descriptor) == 0 else { throw FileFault(side: side, number: errno) }
  }

  func write(_ bytes: UnsafeRawBufferPointer) throws(FileFault) {
    var rest = bytes[...]
    while !rest.isEmpty {
      let count = Darwin.write(
        descriptor, UnsafeRawBufferPointer(rebasing: rest).baseAddress, rest.count)
      if count < 0 && errno == EINTR { continue }
      guard count > 0 else { throw FileFault(side: side, number: errno) }
      rest = rest.dropFirst(count)
    }
  }

  /// The digest and the size of the whole, in pieces that are never all in memory.
  func each(_ piece: (UnsafeRawBufferPointer) throws(FileFault) -> Void) throws(FileFault)
    -> BackupStored
  {
    let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: 1 << 20, alignment: 16)
    defer { buffer.deallocate() }
    var (hash, size) = (SHA256(), 0)
    while true {
      let count = read(descriptor, buffer.baseAddress, buffer.count)
      if count < 0 && errno == EINTR { continue }
      guard count >= 0 else { throw FileFault(side: side, number: errno) }
      if count == 0 { break }
      let bytes = UnsafeRawBufferPointer(rebasing: buffer[..<count])
      hash.update(bufferPointer: bytes)
      size += count
      try piece(bytes)
    }
    let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
    return BackupStored(sha256: digest, size: size)
  }
}

/// What the system knows of a path. Nil when it is not there or may not be seen.
struct PathFacts {
  let isFile: Bool
  let isFolder: Bool
  let size: Int
  let device: dev_t

  init?(_ url: URL, followsLinks: Bool = true) {
    var facts = stat()
    let path = url.path(percentEncoded: false)
    guard (followsLinks ? stat(path, &facts) : lstat(path, &facts)) == 0 else { return nil }
    isFile = facts.st_mode & S_IFMT == S_IFREG
    isFolder = facts.st_mode & S_IFMT == S_IFDIR
    (size, device) = (Int(facts.st_size), facts.st_dev)
  }
}

enum Files {
  typealias Side = FileFault.Side

  /// Our own folder can be changed by the daemon, which has fewer rights than this app. So no part of a path in it may be a
  /// link that leads this app somewhere else.
  private static func noLinks(_ side: Side) -> Int32 {
    side == .data ? O_NOFOLLOW_ANY : O_NOFOLLOW
  }

  /// `to` is new, is for this account only and is on the disk when this returns.
  static func copy(_ from: URL, _ fromSide: Side, _ to: URL, _ toSide: Side) throws -> BackupStored
  {
    let source = try OpenFile(from, O_RDONLY | noLinks(fromSide), fromSide)
    var facts = stat()
    guard fstat(source.descriptor, &facts) == 0, facts.st_mode & S_IFMT == S_IFREG else {
      throw FileFault(side: fromSide, number: EINVAL)
    }
    let target = try OpenFile(to, O_WRONLY | O_CREAT | O_EXCL | noLinks(toSide), toSide)
    let told = try source.each { bytes throws(FileFault) in try target.write(bytes) }
    try target.sync()
    return told
  }

  /// As it lies on the disk, not as memory still has it.
  static func digest(_ url: URL, _ side: Side) throws -> BackupStored {
    let file = try OpenFile(url, O_RDONLY | O_NOFOLLOW, side)
    _ = fcntl(file.descriptor, F_NOCACHE, 1)
    return try file.each { _ in }
  }

  static func rename(_ from: URL, _ to: URL, _ side: Side) throws {
    guard Darwin.rename(from.path(percentEncoded: false), to.path(percentEncoded: false)) == 0
    else { throw FileFault(side: side, number: errno) }
  }
  /// One that is not there is no fault.
  static func remove(_ url: URL, _ side: Side) throws {
    let flags = O_RDONLY | O_DIRECTORY | noLinks(side)
    let fault: Int32
    do {
      let parent = try OpenFile(url.deletingLastPathComponent(), flags, side)
      fault = unlinkat(parent.descriptor, url.lastPathComponent, 0) == 0 ? 0 : errno
    } catch { fault = error.number }
    guard fault == 0 || fault == ENOENT else { throw FileFault(side: side, number: fault) }
  }

  /// Without any link on its way, for `noLinks`.
  static func real(_ folder: URL) throws -> URL {
    guard let path = realpath(folder.path(percentEncoded: false), nil) else {
      throw FileFault(side: .data, number: errno)
    }
    defer { free(path) }
    return URL(filePath: String(cString: path), directoryHint: .isDirectory)
  }
  static func flush(folder: URL, _ side: Side) throws {
    try OpenFile(folder, O_RDONLY | O_DIRECTORY, side).sync()
  }

  /// Whole or not at all, and for this account only.
  static func write(_ data: Data, to url: URL) throws {
    let folder = try real(url.deletingLastPathComponent())
    let url = folder.appending(path: url.lastPathComponent)
    let part = url.appendingPathExtension("part")
    try remove(part, .data)
    do {
      let file = try OpenFile(part, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, .data)
      try data.withUnsafeBytes { bytes throws(FileFault) in try file.write(bytes) }
      try file.sync()
    }
    try rename(part, url, .data)
    try flush(folder: folder, .data)
  }
}
