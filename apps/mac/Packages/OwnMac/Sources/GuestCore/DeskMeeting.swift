import Darwin
import Foundation
import MacCore
import Security
import Synchronization

/// Where the two processes of our helper meet: the one of root, which has the value from the host, and the one in the account
/// of the desktop, which shows it. Root speaks only to a program that is signed as it is itself, and the other one only to root.
public final class DeskMeeting: Sendable {
  private struct State {
    var value: String?
    var end: Int32?
  }

  private let path: String
  private let isOurs: @Sendable (Int32) -> Bool
  private let state = Mutex(State())
  private let sink: AsyncStream<String?>.Continuation
  /// The value that is shown at `LinkPort.desk` by now. Nil: none.
  public let served: AsyncStream<String?>

  public init(
    at path: String = HelperKit.meeting,
    isOurs: @escaping @Sendable (Int32) -> Bool = { DeskMeeting.isDesk($0) }
  ) {
    self.path = path
    self.isOurs = isOurs
    (served, sink) = AsyncStream.makeStream(of: String?.self)
  }

  /// False: nobody can meet here.
  public func stand() -> Bool {
    let door = socket(AF_UNIX, SOCK_STREAM, 0)
    guard door >= 0 else { return false }
    Wire.quiet(door)
    unlink(path)
    guard let at = Self.address(path), Wire.with(at, { bind(door, $0, $1) }) == 0,
      chmod(path, 0o666) == 0, Darwin.listen(door, 4) == 0
    else {
      close(door)
      return false
    }
    Thread.detachNewThread { [self] in
      while true {
        let end = accept(door, nil, nil)
        if end < 0 { if errno == EBADF || errno == EINVAL { return } else { continue } }
        Wire.quiet(end)
        guard isOurs(end) else {
          close(end)
          continue
        }
        Thread.detachNewThread { [self] in listen(to: end) }
      }
    }
    return true
  }

  /// Nil: whatever was shown before is worth nothing any more.
  public func give(_ value: String?) {
    state.withLock { state in
      state.value = value
      if let end = state.end { Self.say(value, to: end) }
    }
  }

  private func listen(to end: Int32) {
    state.withLock { state in
      // The newest one counts, as launchd has started it after the one before.
      if let old = state.end { shutdown(old, SHUT_RDWR) }
      state.end = end
      Self.say(state.value, to: end)
    }
    var lines = LineReading(end, longest: 1024)
    while let line = lines.next() {
      let shown = String(decoding: line, as: UTF8.self)
      state.withLock { state in
        if state.end == end { sink.yield(DeskValue.isOne(shown) ? shown : nil) }
      }
    }
    state.withLock { state in
      if state.end == end {
        state.end = nil
        sink.yield(nil)
      }
      close(end)
    }
  }

  /// The other side: calls `take` with each value, and says back which one is shown then. It returns when root has gone, and
  /// with false when nobody of root was there.
  public static func join(
    at path: String = HelperKit.meeting, isRoot: (Int32) -> Bool = { DeskMeeting.isRoot($0) },
    _ take: (String?) -> Bool
  ) -> Bool {
    let end = socket(AF_UNIX, SOCK_STREAM, 0)
    guard end >= 0 else { return false }
    defer { close(end) }
    Wire.quiet(end)
    guard let at = address(path), Wire.with(at, { connect(end, $0, $1) }) == 0, isRoot(end) else {
      return false
    }
    var lines = LineReading(end, longest: 1024)
    while let line = lines.next() {
      let given = String(decoding: line, as: UTF8.self)
      let value = DeskValue.isOne(given) ? given : nil
      say(take(value) ? value : nil, to: end)
    }
    return true
  }

  private static func say(_ value: String?, to end: Int32) {
    _ = Wire.send(Data((value ?? "").utf8) + [10], to: end)
  }

  private static func address(_ path: String) -> sockaddr_un? {
    var at = sockaddr_un()
    let bytes = Array(path.utf8)
    guard bytes.count < MemoryLayout.size(ofValue: at.sun_path) else { return nil }
    at.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
    at.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &at.sun_path) { $0.copyBytes(from: bytes) }
    return at
  }

  public static func isRoot(_ end: Int32) -> Bool {
    var (account, group): (uid_t, gid_t) = (1, 1)
    return getpeereid(end, &account, &group) == 0 && account == 0
  }

  /// By the token of the process itself, as the number of a process may be another one's a moment later.
  public static func isDesk(_ end: Int32) -> Bool {
    guard let rule = HelperChange.ownRule else { return false }
    var (token, size) = (audit_token_t(), socklen_t(MemoryLayout<audit_token_t>.size))
    guard getsockopt(end, SOL_LOCAL, LOCAL_PEERTOKEN, &token, &size) == 0 else { return false }
    let who = [kSecGuestAttributeAudit: withUnsafeBytes(of: token) { Data($0) }] as CFDictionary
    var code: SecCode?
    guard SecCodeCopyGuestWithAttributes(nil, who, [], &code) == errSecSuccess, let code else {
      return false
    }
    return SecCodeCheckValidity(code, [], rule) == errSecSuccess
  }
}
