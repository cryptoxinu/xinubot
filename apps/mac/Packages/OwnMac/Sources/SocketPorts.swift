import Darwin
import Virtualization

/// The socket device of a guest that runs. What nobody listens on does not answer.
@MainActor public final class SocketPorts: NSObject, GuestPorts {
  private let device: VZVirtioSocketDevice
  private var doors: [Door] = []

  public init(_ device: VZVirtioSocketDevice) { self.device = device }

  public func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void) {
    let door = Door(take)
    doors.append(door)
    device.setSocketListener(door.listener, forPort: port)
  }

  private final class Door: NSObject, VZVirtioSocketListenerDelegate {
    let listener = VZVirtioSocketListener()
    private let take: @Sendable (Int32) -> Void

    init(_ take: @escaping @Sendable (Int32) -> Void) {
      self.take = take
      super.init()
      listener.delegate = self
    }

    func listener(
      _ listener: VZVirtioSocketListener,
      shouldAcceptNewConnection connection: VZVirtioSocketConnection,
      from device: VZVirtioSocketDevice
    ) -> Bool {
      // The framework closes its own number when it lets the connection go.
      let ours = dup(connection.fileDescriptor)
      guard ours >= 0 else { return false }
      _ = fcntl(ours, F_SETFD, FD_CLOEXEC)
      take(ours)
      return true
    }
  }
}
