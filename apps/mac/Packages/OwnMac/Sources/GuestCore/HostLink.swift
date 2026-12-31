import Darwin
import Foundation
import MacCore

/// The guest's end of the socket device, the only way in or out (L60, rule 7).
public enum HostLink {
  /// A connection to a port of `xinu-vm`. Nil while nothing answers there.
  public static func call(_ port: UInt32) -> Int32? {
    let end = socket(AF_VSOCK, SOCK_STREAM, 0)
    guard end >= 0 else { return nil }
    Wire.quiet(end)
    guard Wire.with(address(UInt32(VMADDR_CID_HOST), port), { connect(end, $0, $1) }) == 0 else {
      close(end)
      return nil
    }
    return end
  }

  /// Gives every connection of the host to `take`, which owns it from then on. It returns only when that is not possible.
  public static func listen(on port: UInt32, _ take: (Int32) -> Void) {
    if let door = open(port) { serve(door, take) }
  }

  /// Nil: another program has this port.
  public static func open(_ port: UInt32) -> Int32? {
    let door = socket(AF_VSOCK, SOCK_STREAM, 0)
    guard door >= 0 else { return nil }
    Wire.quiet(door)
    guard Wire.with(address(.max, port), { bind(door, $0, $1) }) == 0, Darwin.listen(door, 4) == 0
    else {
      close(door)
      return nil
    }
    return door
  }

  public static func serve(_ door: Int32, _ take: (Int32) -> Void) {
    defer { close(door) }
    while true {
      var (from, size) = (sockaddr_vm(), socklen_t(MemoryLayout<sockaddr_vm>.size))
      let end = withUnsafeMutablePointer(to: &from) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { accept(door, $0, &size) }
      }
      if end < 0 && errno == EINTR { continue }
      guard end >= 0 else { return }
      // A program of the guest could call here too, and set its clock.
      if from.svm_cid == UInt32(VMADDR_CID_HOST) { take(end) } else { close(end) }
    }
  }

  private static func address(_ cid: UInt32, _ port: UInt32) -> sockaddr_vm {
    var at = sockaddr_vm()
    at.svm_len = UInt8(MemoryLayout<sockaddr_vm>.size)
    at.svm_family = sa_family_t(AF_VSOCK)
    at.svm_port = port
    at.svm_cid = cid
    return at
  }
}
