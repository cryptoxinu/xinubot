import Darwin
import Foundation
import Synchronization

/// One connection of a socket of this Mac, as the daemon's is.
public final class SocketStream: ByteStream {
  private let descriptor: Int32
  private let canRead: Readiness
  private let canWrite: Readiness
  /// The system refuses the option where the other side has already gone. A write there would end this whole program.
  private let isQuiet: Bool
  private let isOver = Mutex(false)

  /// Takes the descriptor over.
  init(_ descriptor: Int32) {
    self.descriptor = descriptor
    _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
    _ = fcntl(descriptor, F_SETFD, FD_CLOEXEC)
    var on: Int32 = 1
    isQuiet =
      setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
      == 0
    let queue = DispatchQueue(label: "link.socket")
    let closing = Closing(descriptor)
    canRead = Readiness(
      DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: queue), closing)
    canWrite = Readiness(
      DispatchSource.makeWriteSource(fileDescriptor: descriptor, queue: queue), closing)
  }

  /// A new connection to a Unix socket.
  public static func connect(unix path: String) throws -> SocketStream {
    let descriptor = socket(AF_UNIX, SOCK_STREAM, 0)
    guard descriptor >= 0 else { throw LinkError.noDaemon }
    guard let isThere = withUnixAddress(path, { Darwin.connect(descriptor, $0, $1) == 0 }), isThere
    else {
      close(descriptor)
      throw LinkError.noDaemon
    }
    return SocketStream(descriptor)
  }

  public func read() async throws -> Data {
    var piece = Data(count: LinkLimits.piece)
    while true {
      try check()
      let (count, fault) = piece.withUnsafeMutableBytes {
        (recv(descriptor, $0.baseAddress, $0.count, 0), errno)
      }
      if count >= 0 {
        try check()
        return piece.prefix(count)
      }
      if fault == EINTR { continue }
      guard fault == EAGAIN else { throw LinkError.cut }
      await canRead.wait()
    }
  }

  public func write(_ data: Data) async throws {
    guard isQuiet else { throw LinkError.cut }
    var rest = data[...]
    while !rest.isEmpty {
      try check()
      let (count, fault) = rest.withUnsafeBytes {
        (Darwin.send(descriptor, $0.baseAddress, $0.count, 0), errno)
      }
      if count >= 0 {
        rest = rest.dropFirst(count)
        continue
      }
      if fault == EINTR { continue }
      guard fault == EAGAIN else { throw LinkError.cut }
      await canWrite.wait()
    }
  }

  public func finish() async throws {
    try check()
    guard shutdown(descriptor, SHUT_WR) == 0 else { throw LinkError.cut }
  }

  /// Whoever waits is woken by it. The descriptor itself is closed when nobody uses it any more.
  public func abort(_ why: StreamEnd) {
    isOver.withLock { $0 = true }
    shutdown(descriptor, SHUT_RDWR)
    canRead.wake()
    canWrite.wake()
  }

  private func check() throws {
    if isOver.withLock({ $0 }) || Task.isCancelled { throw LinkError.cut }
  }
}

/// Closes a descriptor once both sources have let go of it.
private final class Closing: Sendable {
  private let descriptor: Int32
  init(_ descriptor: Int32) { self.descriptor = descriptor }
  deinit { close(descriptor) }
}

/// Waits until a descriptor can be read or written, for one waiter at a time.
final class Readiness: @unchecked Sendable {
  private struct State {
    var waiting: CheckedContinuation<Void, Never>?
    var isOver = false
  }
  private let source: any DispatchSourceProtocol
  private let state = Mutex(State())

  fileprivate init(_ source: any DispatchSourceProtocol, _ closing: Closing) {
    self.source = source
    // The source is suspended while nobody waits.
    source.setEventHandler { [weak self] in self?.ready() }
    source.setCancelHandler { _ = closing }
  }

  init(_ source: any DispatchSourceProtocol, closed: @escaping @Sendable () -> Void) {
    self.source = source
    source.setEventHandler { [weak self] in self?.ready() }
    source.setCancelHandler(handler: closed)
  }

  deinit {
    source.cancel()
    source.resume()
  }

  func wait() async {
    await withTaskCancellationHandler {
      await withCheckedContinuation { one in
        let isOver = state.withLock { state in
          if state.isOver || Task.isCancelled { return true }
          state.waiting = one
          source.resume()
          return false
        }
        if isOver { one.resume() }
      }
    } onCancel: {
      ready()
    }
  }

  /// From now on nobody waits.
  func wake() {
    state.withLock { $0.isOver = true }
    ready()
  }

  private func ready() {
    let one = state.withLock { state in
      guard let one = state.waiting else { return nil as CheckedContinuation<Void, Never>? }
      state.waiting = nil
      source.suspend()
      return one
    }
    one?.resume()
  }
}

/// Nil when the path is too long for the system.
func withUnixAddress<T>(
  _ path: String, _ body: (UnsafePointer<sockaddr>, socklen_t) -> T
) -> T? {
  var address = sockaddr_un()
  let bytes = Array(path.utf8)
  guard bytes.count < MemoryLayout.size(ofValue: address.sun_path) else { return nil }
  address.sun_family = sa_family_t(AF_UNIX)
  withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: bytes) }
  let size = socklen_t(MemoryLayout<sockaddr_un>.size)
  return withUnsafePointer(to: &address) { pointer in
    pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { body($0, size) }
  }
}

/// Takes the connections of a listening socket.
final class SocketListener: @unchecked Sendable {
  private let descriptor: Int32
  private let ready: Readiness
  private let isOver = Mutex(false)

  /// Takes a descriptor over that is bound.
  init(_ descriptor: Int32) throws {
    self.descriptor = descriptor
    guard listen(descriptor, 512) == 0, fcntl(descriptor, F_SETFL, O_NONBLOCK) == 0 else {
      Darwin.close(descriptor)
      throw LinkError.cut
    }
    ready = Readiness(
      DispatchSource.makeReadSource(
        fileDescriptor: descriptor, queue: DispatchQueue(label: "link.listener")),
      closed: { Darwin.close(descriptor) })
  }

  /// Nil once it is closed.
  func next() async -> SocketStream? {
    while !isOver.withLock({ $0 }) && !Task.isCancelled {
      let caller = accept(descriptor, nil, nil)
      if caller >= 0 { return SocketStream(caller) }
      guard [EAGAIN, EINTR, ECONNABORTED].contains(errno) else { return nil }
      if errno == EAGAIN { await ready.wait() }
    }
    return nil
  }

  func close() {
    isOver.withLock { $0 = true }
    ready.wake()
  }
}
