import Darwin
import Foundation
import XinuProtocol

/// Only the daemon chooses a destination. The device, local address and interface must still agree at handover.
struct NearDevice: Equatable, Sendable {
  struct Refusal: Error {
    let state: NearConnected.State
    init(_ state: NearConnected.State) { self.state = state }
  }
  let address: String
  let interface: String
  let port: Int
  let mark: String
  let index: Int
  let localAddress: String

  init(
    address: String, interface: String, port: Int, mark: String, now: NetworkNow,
    faces: [Int: NetworkInterface]?
  ) throws {
    guard now.mark == mark, !now.isUnsure else { throw Refusal(.notHome) }
    guard let ways = now.waysOut, let faces else { throw Refusal(.waysUnknown) }
    guard let target = Self.numeric(address), target.isV4, target.text == address,
      (1...65535).contains(port)
    else { throw Refusal(.notHome) }
    guard !target.isLoopback,
      !faces.values.contains(where: { face in face.own.contains { Self.same($0.address, target) } })
    else { throw Refusal(.thisMac) }
    for way in ways {
      guard let router = Self.numeric(String(way.prefix { $0 != "%" })) else {
        throw Refusal(.waysUnknown)
      }
      if Self.same(router, target) { throw Refusal(.router) }
    }
    guard let home = now.home, home.interface == interface, let local = home.v4,
      let (index, face) = faces.first(where: { $0.value.name == interface }),
      face.link != nil, let mine = face.own.first(where: { $0.address.text == local }),
      mine.address.isV4, mine.isPrivate, home.prefixes.contains(mine.network),
      target.network(mine.bits) == mine.address.network(mine.bits)
    else { throw Refusal(.notHome) }
    if mine.bits < 31 {
      let base = target.network(mine.bits)
      let mask = NetworkAddress([255, 255, 255, 255]).network(mine.bits)
      let broadcast = zip(base, mask).map { $0.0 | ~$0.1 }
      guard target.bytes != base && target.bytes != broadcast else { throw Refusal(.notHome) }
    }
    self.address = address
    self.interface = interface
    self.port = port
    self.mark = mark
    self.index = index
    self.localAddress = local
  }

  private static func numeric(_ text: String) -> NetworkAddress? {
    guard !text.utf8.contains(0) else { return nil }
    var bytes = [UInt8](repeating: 0, count: 16)
    if inet_pton(AF_INET, text, &bytes) == 1 { return NetworkAddress(Array(bytes.prefix(4))) }
    return inet_pton(AF_INET6, text, &bytes) == 1 ? NetworkAddress(bytes) : nil
  }

  private static func same(_ other: NetworkAddress, _ v4: NetworkAddress) -> Bool {
    other == v4 || other.bytes == [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 255, 255] + v4.bytes
  }

  static var nowMS: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

  /// The actor initiates the connection immediately after the checks. Only the wait leaves the actor.
  func dial(by: Int) async throws -> FileHandle {
    let fd = socket(AF_INET, SOCK_STREAM, 0)
    guard fd >= 0 else { throw Refusal(.noAnswer) }
    let file = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var on = Int32(index)
    var target = sockaddr_in()
    target.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    target.sin_family = sa_family_t(AF_INET)
    target.sin_port = UInt16(port).bigEndian
    guard inet_pton(AF_INET, address, &target.sin_addr) == 1,
      fcntl(fd, F_SETFD, FD_CLOEXEC) == 0, fcntl(fd, F_SETFL, O_NONBLOCK) == 0,
      setsockopt(fd, Int32(IPPROTO_IP), IP_BOUND_IF, &on, socklen_t(MemoryLayout<Int32>.size)) == 0,
      by > Self.nowMS
    else { throw Refusal(.noAnswer) }
    let size = socklen_t(target.sin_len)
    let result = withUnsafePointer(to: &target) { pointer in
      pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, size) }
    }
    if result != 0 {
      guard errno == EINPROGRESS else { throw Refusal(.noAnswer) }
      let connected = await withCheckedContinuation { continuation in
        DispatchQueue.global(qos: .userInitiated).async {
          var event = pollfd(fd: fd, events: Int16(POLLOUT), revents: 0)
          let wait = max(0, min(by - Self.nowMS, 3000))
          var error: Int32 = 0
          var length = socklen_t(MemoryLayout<Int32>.size)
          let ok =
            Darwin.poll(&event, 1, Int32(wait)) == 1
            && getsockopt(fd, SOL_SOCKET, SO_ERROR, &error, &length) == 0 && error == 0
          continuation.resume(returning: ok)
        }
      }
      guard connected else { throw Refusal(.noAnswer) }
    }
    return file
  }

  func matches(_ file: FileHandle, now: NetworkNow) -> Bool {
    guard
      let current = try? NearDevice(
        address: address, interface: interface, port: port, mark: mark,
        now: now, faces: SystemNetwork.interfaces(requireAll: true)), current == self
    else { return false }
    func end(peer: Bool) -> sockaddr_in? {
      var socket = sockaddr_in()
      var size = socklen_t(MemoryLayout<sockaddr_in>.size)
      let fd = file.fileDescriptor
      let status = withUnsafeMutablePointer(to: &socket) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
          peer ? getpeername(fd, $0, &size) : getsockname(fd, $0, &size)
        }
      }
      return status == 0 && socket.sin_family == sa_family_t(AF_INET) ? socket : nil
    }
    guard let peer = end(peer: true), let mine = end(peer: false),
      Int(peer.sin_port.bigEndian) == port
    else { return false }
    let remote = withUnsafeBytes(of: peer.sin_addr) { NetworkAddress.text(Array($0)) }
    let own = withUnsafeBytes(of: mine.sin_addr) { NetworkAddress.text(Array($0)) }
    return remote == address && own == localAddress
  }
}
