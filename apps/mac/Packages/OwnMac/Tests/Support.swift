import Darwin
import Foundation

/// A folder of a test, gone with the test.
final class Scratch {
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

/// A program of this Mac that listens on its loopback.
final class Listening: Sendable {
  let port: UInt16
  private let door: Int32

  init() {
    let door = socket(AF_INET, SOCK_STREAM, 0)
    var at = sockaddr_in()
    at.sin_family = sa_family_t(AF_INET)
    at.sin_addr.s_addr = UInt32(INADDR_LOOPBACK).bigEndian
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let bound = withUnsafeMutablePointer(to: &at) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { at in
        bind(door, at, size) == 0 && listen(door, 8) == 0 && getsockname(door, at, &size) == 0
      }
    }
    precondition(bound)
    (self.door, port) = (door, UInt16(bigEndian: at.sin_port))
  }
  deinit { close(door) }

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
