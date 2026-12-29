import Darwin
import Foundation
import MacCore
import Synchronization

/// The way out as the programs of the guest see it: a proxy on the guest's own loopback. Every connection goes on to the
/// host as it is. Who may leave, and with which credential, is judged there and never here.
public final class Passage: Sendable {
  static let mostOpen = 256

  private let host: @Sendable () -> Int32?
  private let open = Mutex(0)

  /// Whether whoever has come in from that port of the loopback may go on.
  private let isFor: @Sendable (UInt16) -> Bool

  /// `host` calls the port of the relay at the host. Nil while nothing answers there.
  public init(
    isFor: @escaping @Sendable (UInt16) -> Bool = { _ in true },
    host: @escaping @Sendable () -> Int32?
  ) {
    self.isFor = isFor
    self.host = host
  }

  /// For everybody but the account for work, whose programs have a way of their own with their own credential (L60, rule 38).
  /// While nothing but our helper runs there nobody has to be looked for.
  public static func isNoWork(_ port: UInt16) -> Bool {
    WorkProcesses.all(of: WorkAccount.number).count <= 1
      || LoopbackOwner.isOther(than: WorkAccount.number, port: port)
  }

  /// The port it stands at, or nil when the system gives it none. 0 asks for any, in tests only.
  public func stand(at port: UInt16) -> UInt16? {
    let made = socket(AF_INET, SOCK_STREAM, 0)
    guard made >= 0 else { return nil }
    Wire.quiet(made)
    var yes: Int32 = 1
    setsockopt(made, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))
    var size = socklen_t(MemoryLayout<sockaddr_in>.size)
    var at = Self.loopback(port)
    guard Wire.with(at, { bind(made, $0, $1) }) == 0, listen(made, 64) == 0,
      withUnsafeMutablePointer(
        to: &at,
        {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getsockname(made, $0, &size) }
        }) == 0
    else {
      close(made)
      return nil
    }
    Thread.detachNewThread { [self] in
      while true {
        var (from, size) = (sockaddr_in(), socklen_t(MemoryLayout<sockaddr_in>.size))
        let client = withUnsafeMutablePointer(to: &from) {
          $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { accept(made, $0, &size) }
        }
        // One that went again before its turn is no reason to end.
        if client >= 0 {
          pass(client, from: UInt16(bigEndian: from.sin_port))
        } else if errno == EBADF || errno == EINVAL {
          break
        }
      }
    }
    return UInt16(bigEndian: at.sin_port)
  }

  /// Asks for the one page that the proxy itself answers, so that the host sees the whole way work once.
  public static func ask(port: UInt16) -> Bool {
    let end = socket(AF_INET, SOCK_STREAM, 0)
    guard end >= 0 else { return false }
    defer { close(end) }
    Wire.quiet(end)
    Wire.wait(end, seconds: 5)
    guard Wire.with(loopback(port), { connect(end, $0, $1) }) == 0,
      Wire.send(ProbePage.request, to: end)
    else { return false }
    var (got, byte) = (Data(), UInt8(0))
    while got.count < ProbePage.answer.count, read(end, &byte, 1) == 1 { got.append(byte) }
    return got == ProbePage.answer
  }

  private static func loopback(_ port: UInt16) -> sockaddr_in {
    var at = sockaddr_in()
    at.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    at.sin_family = sa_family_t(AF_INET)
    at.sin_port = port.bigEndian
    at.sin_addr.s_addr = UInt32(INADDR_LOOPBACK).bigEndian
    return at
  }

  private func pass(_ client: Int32, from port: UInt16) {
    Wire.quiet(client)
    let isOneTooMany = open.withLock { count in
      count += 1
      return count > Self.mostOpen
    }
    Thread.detachNewThread { [self] in
      if !isOneTooMany, isFor(port), let far = host() {
        let back = DispatchGroup()
        back.enter()
        Thread.detachNewThread {
          Wire.pump(from: far, to: client)
          back.leave()
        }
        Wire.pump(from: client, to: far)
        back.wait()
        close(far)
      }
      close(client)
      open.withLock { $0 -= 1 }
    }
  }
}
