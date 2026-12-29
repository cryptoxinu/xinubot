import CryptoKit
import Foundation
import LinkCore
import XinuProtocol
import dnssd

/// How a device finds its host on the same network when no relay helps, for example while the internet is down at home:
/// the host shows a sign by Bonjour, and the device asks for it. What is found is only a place to try. Who answers there
/// is proved by the key, as everywhere.
enum Near {
  /// In `NSBonjourServices` of every app that looks for it or shows it.
  static let type = "_xinu-link._udp"
  static let time: Duration = .seconds(3)

  /// Whoever knows the key knows the sign, and nobody learns the key from it.
  static func sign(of key: LinkKey) -> String {
    SHA256.hash(data: Data("xinu link near\n\(key)".utf8)).prefix(12)
      .map { String(format: "%02x", $0) }.joined()
  }

  static func isGood(_ code: DNSServiceErrorType) -> Bool { code == kDNSServiceErr_NoError }
}

/// What an endpoint needs of its surroundings.
struct Neighbours: Sendable {
  /// Shows where this key can be reached, given the sockets of its endpoint, until the returned function is called.
  var show: @Sendable (LinkKey, [String]) -> (@Sendable () -> Void)?
  /// Where this key was seen: addresses with their ports. It comes to an end by itself.
  var find: @Sendable (LinkKey) async -> [String]?

  static let bonjour = Neighbours(
    show: advertise, find: NearSearch.addresses(of:))

  private static func advertise(_ key: LinkKey, _ sockets: [String]) -> (@Sendable () -> Void)? {
    guard let sign = NearSign(of: key, at: sockets) else { return nil }
    return { sign.end() }
  }
}

/// The sign of one endpoint, for as long as it stands. A host has an endpoint on each of its relays, and each its sign.
final class NearSign: @unchecked Sendable {
  private let service: DNSServiceRef
  private let queue: DispatchQueue

  /// `sockets`: as the library names them, "0.0.0.0:50000". Nil when there is none for IPv4, or no Bonjour.
  init?(of key: LinkKey, at sockets: [String]) {
    let port = sockets.first { !$0.hasPrefix("[") }?.split(separator: ":").last.flatMap {
      UInt16($0)
    }
    guard let port else { return nil }
    let name = "\(Near.sign(of: key))-\(String(UInt32.random(in: .min ... .max), radix: 16))"
    var made: DNSServiceRef?
    let code = DNSServiceRegister(
      &made, 0, 0, name, Near.type, "local.", nil, port.bigEndian, 0, nil,
      // Without this the system says nothing of a sign that it did not take. Nothing depends on it.
      { _, _, _, _, _, _, _ in }, nil)
    guard Near.isGood(code), let made else { return nil }
    service = made
    queue = DispatchQueue(label: "link.sign")
    DNSServiceSetDispatchQueue(made, queue)
  }

  /// Called once.
  func end() { queue.async { [self] in DNSServiceRefDeallocate(service) } }
}

/// One search: the signs, then where the first right one stands.
final class NearSearch: @unchecked Sendable {
  private let sign: String
  private let found = Once<String>()
  private let queue = DispatchQueue(label: "link.search")
  /// Of `queue`, as everything that Bonjour calls.
  private var services: [DNSServiceRef] = []
  private var port: UInt16?

  private init(for key: LinkKey) { sign = Near.sign(of: key) }

  /// Nil when nobody shows the sign of this key within the time.
  static func addresses(of key: LinkKey) async -> [String]? {
    let search = NearSearch(for: key)
    search.queue.async { search.browse() }
    defer { search.queue.async { search.end() } }
    let address = try? await limited(Near.time) { await search.found.wait() }
    return address.flatMap { $0 }.map { [$0] }
  }

  private var context: UnsafeMutableRawPointer { Unmanaged.passUnretained(self).toOpaque() }

  private static func of(_ context: UnsafeMutableRawPointer?) -> NearSearch? {
    context.map { Unmanaged<NearSearch>.fromOpaque($0).takeUnretainedValue() }
  }

  private func keep(_ service: DNSServiceRef?, _ code: DNSServiceErrorType) {
    guard Near.isGood(code), let service else { return }
    services.append(service)
    DNSServiceSetDispatchQueue(service, queue)
  }

  private func end() {
    for service in services { DNSServiceRefDeallocate(service) }
    services = []
  }

  private func browse() {
    var service: DNSServiceRef?
    let code = DNSServiceBrowse(
      &service, 0, 0, Near.type, "local.",
      { _, flags, interface, code, name, type, domain, context in
        guard Near.isGood(code), flags & UInt32(kDNSServiceFlagsAdd) != 0,
          let search = NearSearch.of(context), let name, let type, let domain,
          String(cString: name).hasPrefix(search.sign + "-")
        else { return }
        search.resolve(name, type, domain, interface)
      }, context)
    keep(service, code)
  }

  private func resolve(
    _ name: UnsafePointer<CChar>, _ type: UnsafePointer<CChar>, _ domain: UnsafePointer<CChar>,
    _ interface: UInt32
  ) {
    var service: DNSServiceRef?
    let code = DNSServiceResolve(
      &service, 0, interface, name, type, domain,
      { _, _, interface, code, _, host, port, _, _, context in
        guard Near.isGood(code), let host else { return }
        NearSearch.of(context)?.look(up: host, UInt16(bigEndian: port), interface)
      }, context)
    keep(service, code)
  }

  private func look(up host: UnsafePointer<CChar>, _ port: UInt16, _ interface: UInt32) {
    // The answer comes without the port, so each search takes the first one that it hears of.
    guard self.port == nil else { return }
    self.port = port
    var service: DNSServiceRef?
    let code = DNSServiceGetAddrInfo(
      &service, 0, interface, DNSServiceProtocol(kDNSServiceProtocol_IPv4), host,
      { _, flags, _, code, _, address, _, context in
        guard Near.isGood(code), flags & UInt32(kDNSServiceFlagsAdd) != 0, let address,
          Int32(address.pointee.sa_family) == AF_INET, let search = NearSearch.of(context),
          let port = search.port
        else { return }
        let ip = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
          UInt32(bigEndian: $0.pointee.sin_addr.s_addr)
        }
        let parts = [24, 16, 8, 0].map { String(ip >> $0 & 255) }
        search.found.set("\(parts.joined(separator: ".")):\(port)")
      }, context)
    keep(service, code)
  }
}
