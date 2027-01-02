import Darwin
import Foundation
import Synchronization
import Virtualization

/// A network card that leads nowhere. Without one macOS calls itself offline and lets no app ask the proxy (E11). Every
/// frame of the guest ends here: it is counted, thrown away and never answered.
public final class SilentCard: Sendable {
  /// Longer than any frame.
  private static let longest = 65_536

  private let guestEnd: FileHandle
  private let ours: Int32
  private let queue = DispatchQueue(label: "xinu.vm.card")
  private nonisolated(unsafe) let source: any DispatchSourceRead
  private let count = Mutex(0)

  public init() throws {
    var ends: [Int32] = [-1, -1]
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &ends) == 0 else {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
    for end in ends {
      _ = fcntl(end, F_SETFD, FD_CLOEXEC)
      // As the framework asks for it: room to receive is four times the room to send.
      var (receive, send): (Int32, Int32) = (1 << 20, 1 << 18)
      setsockopt(end, SOL_SOCKET, SO_RCVBUF, &receive, socklen_t(MemoryLayout<Int32>.size))
      setsockopt(end, SOL_SOCKET, SO_SNDBUF, &send, socklen_t(MemoryLayout<Int32>.size))
    }
    let descriptor = ends[0]
    ours = descriptor
    guestEnd = FileHandle(fileDescriptor: ends[1], closeOnDealloc: true)
    source = DispatchSource.makeReadSource(fileDescriptor: descriptor, queue: queue)
    source.setEventHandler { [weak self] in self?.throwAway() }
    source.setCancelHandler { Darwin.close(descriptor) }
    source.activate()
  }

  deinit { source.cancel() }

  /// How many frames the guest has sent.
  public var frames: Int { count.withLock { $0 } }

  func device() -> VZVirtioNetworkDeviceConfiguration {
    let device = VZVirtioNetworkDeviceConfiguration()
    device.attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: guestEnd)
    return device
  }

  /// Any other attachment, such as the framework's shared network, leads somewhere.
  func isAttached(to device: VZNetworkDeviceConfiguration) -> Bool {
    (device.attachment as? VZFileHandleNetworkDeviceAttachment)?.fileHandle === guestEnd
  }

  /// The number of the guest's end, for a test that is the guest.
  var guestDescriptor: Int32 { guestEnd.fileDescriptor }

  /// Waits until everything that was sent before has been thrown away.
  func settle() { queue.sync { throwAway() } }

  private func throwAway() {
    var frame = [UInt8](repeating: 0, count: Self.longest)
    while recv(ours, &frame, frame.count, MSG_DONTWAIT) > 0 { count.withLock { $0 += 1 } }
  }
}
