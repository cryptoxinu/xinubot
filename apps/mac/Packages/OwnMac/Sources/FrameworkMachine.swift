import Darwin
import Foundation
import Virtualization

/// The model and the identity of a guest, as `machine.json` keeps them. Both are made with the guest and never change.
public struct MachineIdentity: Codable, Equatable, Sendable {
  public var model: Data
  public var identity: Data

  public init(model: Data, identity: Data) {
    self.model = model
    self.identity = identity
  }
}

/// A guest of Apple's framework, made of the files in its folder.
@MainActor public final class FrameworkMachine: NSObject, GuestMachine {
  private let machine: VZVirtualMachine
  private let device: VZVirtioSocketDevice
  private let ports: SocketPorts
  /// Its frames end here for as long as the guest lives.
  private let card: SilentCard
  private let ended: @MainActor (Bool) -> Void

  /// `ended` is called when the guest stops by itself. True: with a fault.
  public init(
    folder: URL, helper: URL?, size: GuestSize, ended: @escaping @MainActor (Bool) -> Void
  ) throws {
    let files = GuestFolder(root: folder)
    card = try SilentCard()
    let made = try GuestConfiguration.make(
      platform: try Self.platform(in: files.live),
      disks: GuestDisks(own: files.live.appending(path: GuestFolder.disk), helper: helper),
      size: size, card: card)
    try made.validate()
    machine = VZVirtualMachine(configuration: made)
    guard let device = machine.socketDevices.first as? VZVirtioSocketDevice else {
      throw ConfigurationFault.link
    }
    self.device = device
    ports = SocketPorts(device)
    self.ended = ended
    super.init()
    machine.delegate = self
  }

  private static func platform(in live: URL) throws -> VZMacPlatformConfiguration {
    let kept = try JSONDecoder().decode(
      MachineIdentity.self, from: Data(contentsOf: live.appending(path: GuestFolder.machine)))
    guard let model = VZMacHardwareModel(dataRepresentation: kept.model),
      let identity = VZMacMachineIdentifier(dataRepresentation: kept.identity)
    else { throw CocoaError(.fileReadCorruptFile) }
    let platform = VZMacPlatformConfiguration()
    platform.hardwareModel = model
    platform.machineIdentifier = identity
    platform.auxiliaryStorage = VZMacAuxiliaryStorage(
      url: live.appending(path: GuestFolder.startStorage))
    return platform
  }

  public func start() async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      machine.start { done.resume(with: $0) }
    }
  }
  public func halt() async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      machine.pause { done.resume(with: $0) }
    }
  }
  public func goOn() async throws {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      machine.resume { done.resume(with: $0) }
    }
  }

  public func listen(on port: UInt32, _ take: @escaping @Sendable (Int32) -> Void) {
    ports.listen(on: port, take)
  }

  public func call(port: UInt32) async -> Int32? {
    await withCheckedContinuation { (done: CheckedContinuation<Int32?, Never>) in
      device.connect(toPort: port) { result in
        guard case .success(let connection) = result else { return done.resume(returning: nil) }
        // The framework closes its own number when it lets the connection go.
        let ours = dup(connection.fileDescriptor)
        if ours >= 0 { _ = fcntl(ours, F_SETFD, FD_CLOEXEC) }
        done.resume(returning: ours >= 0 ? ours : nil)
      }
    }
  }
}

extension FrameworkMachine: VZVirtualMachineDelegate {
  public nonisolated func guestDidStop(_ virtualMachine: VZVirtualMachine) {
    MainActor.assumeIsolated { ended(false) }
  }
  public nonisolated func virtualMachine(
    _ virtualMachine: VZVirtualMachine, didStopWithError error: any Error
  ) { MainActor.assumeIsolated { ended(true) } }
}
