import Darwin
import Foundation
import Testing

/// A folder of a test, gone with the test.
final class Scratch: Sendable {
  let url: URL

  init() throws {
    url = FileManager.default.temporaryDirectory.appending(path: "own-mac-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
  }
  deinit { try? FileManager.default.removeItem(at: url) }

  /// An empty disk of 1 MB.
  func disk(_ name: String) throws -> URL {
    let file = url.appending(path: name)
    try Data(count: 1 << 20).write(to: file)
    return file
  }
}

/// Work that blocks, on a thread of its own. All tests share as many threads as the Mac has cores, so a test that blocks
/// one keeps the side that should answer it from its turn.
func aside<T: Sendable>(_ work: @escaping @Sendable () -> T) async -> T {
  await withCheckedContinuation { done in
    Thread.detachNewThread { done.resume(returning: work()) }
  }
}

/// Two connected ends of one connection, as the socket device hands them over.
func pair() -> (guest: Int32, host: Int32) {
  var ends: [Int32] = [-1, -1]
  precondition(socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0)
  var on: Int32 = 1
  setsockopt(ends[0], SOL_SOCKET, SO_NOSIGPIPE, &on, 4)
  return (ends[0], ends[1])
}

func say(_ text: String, to end: Int32) {
  let bytes = Array(text.utf8)
  _ = write(end, bytes, bytes.count)
}

/// Everything until the other side ends, or nothing more came for five seconds.
func everything(from end: Int32) -> String {
  var time = timeval(tv_sec: 5, tv_usec: 0)
  setsockopt(end, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
  var (got, chunk) = (Data(), [UInt8](repeating: 0, count: 4096))
  while true {
    let count = read(end, &chunk, chunk.count)
    guard count > 0 else { return String(decoding: got, as: UTF8.self) }
    got.append(contentsOf: chunk[..<count])
  }
}

/// The proxy of the daemon: a program that listens at a Unix socket.
final class Listening: Sendable {
  let path: String
  private let door: Int32

  init() throws {
    // Short, because the system takes no path of more than 103 bytes.
    path = FileManager.default.temporaryDirectory
      .appending(path: "xm-\(UUID().uuidString.prefix(8)).sock").path(percentEncoded: false)
    door = socket(AF_UNIX, SOCK_STREAM, 0)
    var at = sockaddr_un()
    at.sun_family = sa_family_t(AF_UNIX)
    let bytes = Array(path.utf8)
    try #require(bytes.count < MemoryLayout.size(ofValue: at.sun_path))
    withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: bytes) }
    let isBound = withUnsafePointer(to: &at) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        bind(door, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0 && listen(door, 8) == 0
      }
    }
    try #require(isBound)
  }
  deinit {
    close(door)
    unlink(path)
  }

  /// The next connection, or nil when none came within so many milliseconds.
  func next(within ms: Int32 = 5000) -> Int32? {
    var one = pollfd(fd: door, events: Int16(POLLIN), revents: 0)
    return poll(&one, 1, ms) == 1 ? accept(door, nil, nil) : nil
  }

  /// Reads the first lines of a request.
  func head(of end: Int32) -> String {
    var (got, byte) = ("", UInt8(0))
    while !got.hasSuffix("\r\n\r\n"), read(end, &byte, 1) == 1 {
      got.unicodeScalars.append(Unicode.Scalar(byte))
    }
    return got
  }
}
