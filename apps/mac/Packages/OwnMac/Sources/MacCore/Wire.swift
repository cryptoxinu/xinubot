import Darwin
import Foundation

/// The ports of the socket device. Nothing else answers there.
public enum LinkPort {
  /// At the host: the way out.
  public static let relay: UInt32 = 3128
  /// In the guest: its helper.
  public static let helper: UInt32 = 3129
  /// In the guest: its helper, for what the view and the one folder ask. Any program there could listen in its place, so
  /// nobody connects before the helper has said at `helper` that it does, and shows the `DeskValue` of that (`InsideHello`).
  public static let desk: UInt32 = 3130
  /// In the guest: the helper of its second account, for the work of bots (L60c). It shows a `WorkValue`.
  public static let work: UInt32 = 3131
  /// At the host: the way out for that work. Each program brings a credential of its own.
  public static let relayWork: UInt32 = 3132
}

/// The one page that the daemon's proxy answers itself. The helper asks for it through the way that all programs of the guest
/// use, and `xinu-vm` sees the answer go by: then the whole way works.
public enum ProbePage {
  public static let request = Data(
    "GET http://prime.test/ HTTP/1.1\r\nHost: prime.test\r\n\r\n".utf8)
  /// The first line of a request for it.
  public static let line = Data("GET http://prime.test/ HTTP/1.1\r\n".utf8)
  public static let answer = Data("HTTP/1.1 200".utf8)
}

/// What `xinu-vm` and the helper in the guest both do with the two ends of a connection. It blocks the thread it runs on.
public enum Wire {
  /// Until one side has ended. Then the other learns that nothing comes any more. `start` gets the first `count` bytes once
  /// they are there, however many reads they took.
  public static func pump(
    from: Int32, to: Int32, first count: Int = 0, start: (Data) -> Void = { _ in }
  ) {
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    var begun = Data()
    while true {
      let got = read(from, &chunk, chunk.count)
      if got < 0 && errno == EINTR { continue }
      guard got > 0 else { break }
      if begun.count < count {
        begun.append(contentsOf: chunk[..<min(got, count - begun.count)])
        if begun.count == count { start(begun) }
      }
      guard send(Data(chunk[..<got]), to: to) else { break }
    }
    shutdown(to, SHUT_WR)
    // What cannot be handed on is not asked for either.
    shutdown(from, SHUT_RD)
  }

  public static func send(_ bytes: Data, to end: Int32) -> Bool {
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
  public static func quiet(_ end: Int32) {
    var on: Int32 = 1
    setsockopt(end, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    _ = fcntl(end, F_SETFD, FD_CLOEXEC)
  }

  /// How long a read may wait. 0: as long as it takes.
  public static func wait(_ end: Int32, seconds: Double) {
    var time = timeval(tv_sec: Int(seconds), tv_usec: 0)
    setsockopt(end, SOL_SOCKET, SO_RCVTIMEO, &time, socklen_t(MemoryLayout<timeval>.size))
  }

  /// `call` is `bind` or `connect`, with the address as it wants it.
  public static func with<Address>(
    _ address: Address, _ call: (UnsafePointer<sockaddr>, socklen_t) -> Int32
  ) -> Int32 {
    withUnsafePointer(to: address) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        call($0, socklen_t(MemoryLayout<Address>.size))
      }
    }
  }
}
