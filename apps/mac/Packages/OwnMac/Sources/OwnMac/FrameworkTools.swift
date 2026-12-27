import AppKit
import HelperCore
import MacCore
import Synchronization
import Virtualization

/// Apple's image, its installer and the first start, all through the framework's public calls.
@MainActor public final class FrameworkTools: MakingTools {
  /// The length of the guest's disk, 100 GiB. It is a sparse file (R-222, L60 rule 5).
  static let diskBytes = 107_374_182_400
  /// Of an image. The daemon keeps 27 GB free for it, and what it needs beyond that must not take the place of others.
  static let mostBytes = 30_000_000_000
  /// Seconds before a download is taken up again, longer each time.
  private nonisolated static func pause(before attempt: Int) -> Double {
    min(pow(2, Double(attempt)), 60)
  }

  private let clock: any HostClock
  private var window: SetUpWindow?

  public init(clock: any HostClock) { self.clock = clock }

  public func newest() async throws -> AppleImage? {
    try await withCheckedThrowingContinuation {
      (done: CheckedContinuation<AppleImage?, any Error>) in
      VZMacOSRestoreImage.fetchLatestSupported { result in
        done.resume(
          with: result.map { image -> AppleImage? in
            AppleImage(
              url: image.url, os: Self.words(image.operatingSystemVersion),
              needs: Self.supported(image).map(Self.least))
          })
      }
    }
  }

  public func fetch(_ image: AppleImage, to file: URL, _ percent: @escaping Percent) async throws {
    let last = Changes()
    let download = try Download(
      image.url, to: file, most: Self.mostBytes, isAllowed: AppleImage.isApples
    ) { now in
      if last.isNew(now) { Task { @MainActor in percent(now) } }
    }
    try await download.run { [clock] in try await clock.sleep(seconds: Self.pause(before: $0)) }
  }

  /// What the image needs, as plain values: the framework's own cannot go from one thread to another.
  private struct Needs: Sendable {
    let model: Data
    let least: GuestSize
    let os: String
  }

  /// How this Mac runs the image. Nil: it does not, as the framework says of the image or of the Mac that it needs.
  private nonisolated static func supported(
    _ image: VZMacOSRestoreImage
  ) -> VZMacOSConfigurationRequirements? {
    guard image.isSupported, let need = image.mostFeaturefulSupportedConfiguration,
      need.hardwareModel.isSupported
    else { return nil }
    return need
  }

  private nonisolated static func least(_ need: VZMacOSConfigurationRequirements) -> GuestSize {
    GuestSize(
      memoryMb: need.minimumSupportedMemorySize >> 20,
      cpus: need.minimumSupportedCPUCount)
  }

  private func needs(of image: URL) async throws -> Needs {
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Needs, any Error>) in
      VZMacOSRestoreImage.load(from: image) { result in
        done.resume(
          with: result.flatMap { image in
            guard let need = Self.supported(image) else { return .failure(MakingFault.refused) }
            return .success(
              Needs(
                model: need.hardwareModel.dataRepresentation,
                least: Self.least(need),
                os: Self.words(image.operatingSystemVersion)))
          })
      }
    }
  }

  public func install(
    _ image: URL, into set: URL, size: GuestSize, _ percent: @escaping Percent
  ) async throws -> String {
    // It reads the image with Apple's own check of it.
    let needs = try await needs(of: image)
    guard let model = VZMacHardwareModel(dataRepresentation: needs.model) else {
      throw MakingFault.noImage
    }
    guard needs.least.memoryMb <= size.memoryMb, needs.least.cpus <= size.cpus else {
      throw MakingFault.larger
    }
    let identity = MachineIdentity(
      model: needs.model, identity: VZMacMachineIdentifier().dataRepresentation, os: needs.os)
    try JSONEncoder().encode(identity)
      .write(to: set.appending(path: GuestFolder.machine), options: .withoutOverwriting)
    _ = try VZMacAuxiliaryStorage(
      creatingStorageAt: set.appending(path: GuestFolder.startStorage), hardwareModel: model,
      options: [])
    try Self.makeDisk(set.appending(path: GuestFolder.disk))
    let made = try FrameworkMachine(
      set: set, helper: nil, size: size,
      // How it ends the installer says.
      ended: { _ in })
    try await made.install(image, percent)
    return needs.os
  }

  static func makeDisk(_ file: URL) throws {
    let disk = open(
      file.path(percentEncoded: false), O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0o600)
    guard disk >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    defer { close(disk) }
    guard ftruncate(disk, off_t(diskBytes)) == 0 else {
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }
  }

  public func first(
    _ set: URL, kit: URL, size: GuestSize, login: GuestLogin,
    ended: @escaping @MainActor (FirstEnd) -> Void
  ) throws -> any GuestMachine {
    let made = try FrameworkMachine(set: set, helper: kit, size: size, login: login) {
      [weak self] hasFailed in
      self?.window?.close()
      self?.window = nil
      ended(hasFailed ? .failed : .off)
    }
    window = SetUpWindow(screen: made.screen(), password: login.password) { ended(.closed) }
    return made
  }

  nonisolated static func words(_ os: OperatingSystemVersion) -> String {
    "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"
  }
}

/// Lets a number through only when it is another than the last one.
final class Changes: Sendable {
  private let last = Mutex<Int?>(nil)
  func isNew(_ number: Int) -> Bool {
    last.withLock { last in
      defer { last = number }
      return last != number
    }
  }
}
