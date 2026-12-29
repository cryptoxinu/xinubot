import Darwin

/// Other programs of this Mac listen on loopback and trust whoever comes. The library chooses by itself where it sends,
/// so the system has to refuse those places to this program: `LinkSandbox` of Xinu Host does, at each connection and at
/// each datagram, also after the network has changed (R-716). Here the program only looks whether it is in there.
enum Confinement {
  /// Nobody has to listen there. Outside the sandbox the answer is another one than "not permitted".
  private static let port: UInt16 = 9

  static var holds: Bool { isRefused(SOCK_STREAM) && isRefused(SOCK_DGRAM) }

  private static func isRefused(_ kind: Int32) -> Bool {
    let descriptor = socket(AF_INET, kind, 0)
    guard descriptor >= 0 else { return false }
    defer { close(descriptor) }
    _ = fcntl(descriptor, F_SETFL, O_NONBLOCK)
    var address = sockaddr_in()
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = INADDR_LOOPBACK.bigEndian
    let size = socklen_t(MemoryLayout<sockaddr_in>.size)
    let result = withUnsafePointer(to: &address) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
        kind == SOCK_STREAM
          ? connect(descriptor, $0, size) : Int32(sendto(descriptor, "", 0, 0, $0, size))
      }
    }
    return result != 0 && errno == EPERM
  }
}
