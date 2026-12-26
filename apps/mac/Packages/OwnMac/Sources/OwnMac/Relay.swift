import Darwin
import Foundation
import MacCore
import Synchronization

/// Where the guest's connections come in. The real one is the socket device of the framework.
@MainActor public protocol GuestPorts {
  /// `take` owns the descriptor from then on.
  func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void)
}

/// The guest's only way out (rule 8): each connection to the one port goes to the daemon's proxy, with the credential of this
/// start, and to nothing else. It takes no port of this Mac for that (R-586, point 5). Once closed it never opens again: a new start has a relay of its own.
public final class Relay: Sendable {
  /// The only port of the host that answers the guest.
  public static let port: UInt32 = 3128
  static let mostOpen = 256
  /// For the first lines of a request.
  static let patience: Double = 10
  private static let nobody = Data("HTTP/1.1 407".utf8)

  private struct State {
    var isClosed = false
    var next = 0
    var open: [Int: [Int32]] = [:]
    var answered = 0
  }

  private let credential: ProxyCredential
  /// The Unix socket of the proxy, in a folder that only this account can enter.
  private let way: String
  private let heard: @Sendable () -> Void
  private let state = Mutex(State())

  /// `heard` is called each time the proxy has answered.
  public init(
    way: String, credential: ProxyCredential, heard: @escaping @Sendable () -> Void = {}
  ) {
    self.way = way
    self.credential = credential
    self.heard = heard
  }

  /// How many connections the proxy has answered. One that it does not know the credential of is none.
  public var answered: Int { state.withLock { $0.answered } }

  @MainActor public func attach(to ports: some GuestPorts) {
    ports.listen(on: Self.port) { self.serve($0) }
  }

  /// Ends every connection now and takes no other one.
  public func close() {
    state.withLock { state in
      state.isClosed = true
      // Only shut down here: whoever reads them closes them, so that no number is used twice.
      for ends in state.open.values { for end in ends { shutdown(end, SHUT_RDWR) } }
    }
  }

  func serve(_ guest: Int32) {
    quiet(guest)
    let taken: Int? = state.withLock { state in
      guard !state.isClosed, state.open.count < Self.mostOpen else { return nil }
      state.next += 1
      state.open[state.next] = [guest]
      return state.next
    }
    guard let id = taken else {
      Darwin.close(guest)
      return
    }
    Thread.detachNewThread { [self] in
      let proxy = carry(guest, id)
      state.withLock { _ = $0.open.removeValue(forKey: id) }
      if let proxy { Darwin.close(proxy) }
      Darwin.close(guest)
    }
  }

  /// Runs until both sides have ended. Gives back the end at the proxy, which nobody has closed yet.
  private func carry(_ guest: Int32, _ id: Int) -> Int32? {
    guard let (head, rest) = firstLines(of: guest),
      let asked = ProxyHead.authorised(head, by: credential),
      let proxy = dial()
    else { return nil }
    let isOpen = state.withLock { state -> Bool in
      guard !state.isClosed else { return false }
      state.open[id] = [guest, proxy]
      return true
    }
    guard isOpen, send(asked + rest, to: proxy) else { return proxy }
    let back = DispatchGroup()
    back.enter()
    Thread.detachNewThread { [self] in
      pump(from: proxy, to: guest) { start in
        guard !start.starts(with: Self.nobody) else { return }
        state.withLock { $0.answered += 1 }
        heard()
      }
      back.leave()
    }
    pump(from: guest, to: proxy) { _ in }
    back.wait()
    return proxy
  }

  /// Nil when they do not come in time, or are too long.
  private func firstLines(of guest: Int32) -> (head: Data, rest: Data)? {
    let start = ContinuousClock.now
    var got = Data()
    var chunk = [UInt8](repeating: 0, count: 16 * 1024)
    wait(guest, seconds: Self.patience)
    defer { wait(guest, seconds: 0) }
    while got.count <= ProxyHead.most {
      if let end = got.range(of: ProxyHead.end) {
        return (Data(got[..<end.upperBound]), Data(got[end.upperBound...]))
      }
      let count = read(guest, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      guard count > 0, ContinuousClock.now - start < .seconds(Self.patience) else { return nil }
      got.append(contentsOf: chunk[..<count])
    }
    return nil
  }

  /// Nil when nobody listens there, and when the path is longer than the system takes.
  private func dial() -> Int32? {
    var to = sockaddr_un()
    let path = Array(way.utf8)
    guard path.count < MemoryLayout.size(ofValue: to.sun_path) else { return nil }
    let made = socket(AF_UNIX, SOCK_STREAM, 0)
    guard made >= 0 else { return nil }
    _ = fcntl(made, F_SETFD, FD_CLOEXEC)
    quiet(made)
    to.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &to.sun_path) { $0.copyBytes(from: path) }
    let result = withUnsafePointer(to: &to) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        connect(made, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard result == 0 else {
      Darwin.close(made)
      return nil
    }
    return made
  }

  private func pump(from: Int32, to: Int32, first: (Data) -> Void) {
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    var isFirst = true
    while true {
      let count = read(from, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      guard count > 0 else { break }
      if isFirst { first(Data(chunk[..<count])) }
      isFirst = false
      guard send(Data(chunk[..<count]), to: to) else { break }
    }
    shutdown(to, SHUT_WR)
    // What cannot be handed on is not asked for either.
    shutdown(from, SHUT_RD)
  }

  private func send(_ bytes: Data, to end: Int32) -> Bool {
    bytes.withUnsafeBytes { all in
      var sent = 0
      while sent < all.count {
        let count = write(end, all.baseAddress! + sent, all.count - sent)
        if count < 0 && errno == EINTR { continue }
        guard count > 0 else { return false }
        sent += count
      }
      return true
    }
  }

  /// A side that has gone is an error of a write and never the end of this program.
  private func quiet(_ end: Int32) {
    var on: Int32 = 1
    setsockopt(end, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
  }

  private func wait(_ end: Int32, seconds: Double) {
    var time = timeval(tv_sec: Int(seconds), tv_usec: 0)
    setsockopt(end, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
  }
}
