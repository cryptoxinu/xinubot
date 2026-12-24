import Darwin
import HelperCore

/// An anonymous pair of connected sockets. It has no name, so no other process can find or join it.
struct ChannelPair {
  let ours: Int32
  let theirs: Int32

  init() throws {
    var ends: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_STREAM, 0, &ends) == 0 else {
      throw LaunchFault.system("socketpair", errno)
    }
    // No other program that this app starts may inherit an end.
    for end in ends { _ = fcntl(end, F_SETFD, FD_CLOEXEC) }
    (ours, theirs) = (ends[0], ends[1])
  }
}
