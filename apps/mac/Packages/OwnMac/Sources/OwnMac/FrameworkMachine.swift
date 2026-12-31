import Darwin
import Foundation
import MacCore
import Virtualization

/// A guest of Apple's framework, made of the files in its folder.
@MainActor public final class FrameworkMachine: NSObject, GuestMachine {
  private let machine: VZVirtualMachine
  private let device: VZVirtioSocketDevice
  private let ports: SocketPorts
  /// Its frames end here for as long as the guest lives.
  private let card: SilentCard
  private let login: GuestLogin?
  private let ended: @MainActor (Bool) -> Void

  /// `set`: the folder with everything that starts together. `login`: at the very first start, the account that the
  /// framework makes in it. `ended` is called when the guest stops by itself. True: with a fault.
  public init(
    set: URL, helper: URL?, size: GuestSize, login: GuestLogin? = nil,
    ended: @escaping @MainActor (Bool) -> Void
  ) throws {
    card = try SilentCard()
    let made = try GuestConfiguration.make(
      platform: try Self.platform(in: set),
      disks: GuestDisks(own: set.appending(path: GuestFolder.disk), helper: helper),
      size: size, card: card)
    try made.validate()
    machine = VZVirtualMachine(configuration: made)
    guard let device = machine.socketDevices.first as? VZVirtioSocketDevice else {
      throw ConfigurationFault.link
    }
    self.device = device
    ports = SocketPorts(device)
    self.login = login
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
    guard model.isSupported else { throw ConfigurationFault.model }
    let platform = VZMacPlatformConfiguration()
    platform.hardwareModel = model
    platform.machineIdentifier = identity
    platform.auxiliaryStorage = VZMacAuxiliaryStorage(
      url: live.appending(path: GuestFolder.startStorage))
    return platform
  }

  public func start() async throws {
    let options = VZMacOSVirtualMachineStartOptions()
    if let login {
      let first = VZMacGuestProvisioningOptions()
      first.fullName = "Xinu"
      first.username = login.username
      first.password = login.password
      first.logsInAutomatically = true
      first.enablesRemoteLogin = false
      try options.setGuestProvisioning(first)
    }
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      machine.start(options: options) { fault in
        if let fault { done.resume(throwing: fault) } else { done.resume() }
      }
    }
  }
  /// Installs macOS from an image that lies on this Mac. It is off afterwards.
  func install(_ image: URL, _ percent: @escaping @MainActor (Int) -> Void) async throws {
    let installer = VZMacOSInstaller(virtualMachine: machine, restoringFromImageAt: image)
    let last = Changes()
    let watching = installer.progress.observe(\.fractionCompleted) { progress, _ in
      let now = Int(progress.fractionCompleted * 100)
      if last.isNew(now) { Task { @MainActor in percent(now) } }
    }
    defer { watching.invalidate() }
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
      installer.install { done.resume(with: $0) }
    }
  }
  /// Its screen, with keyboard and mouse of whoever sits in front of it.
  func screen() -> VZVirtualMachineView {
    let view = VZVirtualMachineView()
    view.virtualMachine = machine
    return view
  }
  public func openScreen() -> (any GuestScreen)? { HiddenScreen(screen()) }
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
  ) {
    try? FileHandle.standardError.write(
      contentsOf: Data("the guest stopped by itself: \(error)\n".utf8))
    MainActor.assumeIsolated { ended(true) }
  }
}
