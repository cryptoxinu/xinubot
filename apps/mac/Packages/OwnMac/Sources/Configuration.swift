import Foundation
import Virtualization

/// What a guest could share with this Mac. The framework has no camera of its own: one would come over USB, or as a device
/// that somebody made, which is `other`.
public enum ShareKind: String, CaseIterable, Codable, Sendable {
  case folder, clipboard, sound, microphone, usb, other
}

/// Why a configuration is not started.
public enum ConfigurationFault: Error, Equatable {
  case shares([ShareKind])
  /// It has a network card that is not the silent one, or none, or more than one.
  case network
  /// It has another disk than the guest's own and the read-only one of the helper.
  case storage
  /// It has no socket device, or more than one, and so no link.
  case link
}

/// The size of a guest, as the daemon says it.
public struct GuestSize: Codable, Equatable, Sendable {
  public var memoryMb: UInt64
  public var cpus: Int

  public init(memoryMb: UInt64, cpus: Int) {
    self.memoryMb = memoryMb
    self.cpus = cpus
  }
}

/// The disks of a guest. `helper` is the read-only one from which the owner installs our program.
public struct GuestDisks: Equatable, Sendable {
  public var own: URL
  public var helper: URL?

  public init(own: URL, helper: URL?) {
    self.own = own
    self.helper = helper
  }
}

/// The one configuration of a bot's Mac: nothing shared, a card that leads nowhere, and the socket device as the link.
public enum GuestConfiguration {
  static let width = 1440
  static let height = 900

  public static func make(
    platform: VZPlatformConfiguration, disks: GuestDisks, size: GuestSize, card: SilentCard
  ) throws -> VZVirtualMachineConfiguration {
    let made = VZVirtualMachineConfiguration()
    made.bootLoader = VZMacOSBootLoader()
    made.platform = platform
    made.cpuCount = size.cpus
    made.memorySize = size.memoryMb * 1024 * 1024
    let screen = VZMacGraphicsDeviceConfiguration()
    screen.displays = [
      VZMacGraphicsDisplayConfiguration(
        widthInPixels: width, heightInPixels: height, pixelsPerInch: 80)
    ]
    made.graphicsDevices = [screen]
    made.keyboards = [VZMacKeyboardConfiguration()]
    made.pointingDevices = [VZUSBScreenCoordinatePointingDeviceConfiguration()]
    made.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    made.socketDevices = [VZVirtioSocketDeviceConfiguration()]
    made.storageDevices = try [disk(disks.own, isReadOnly: false)]
    if let helper = disks.helper {
      made.storageDevices.append(try disk(helper, isReadOnly: true))
    }
    made.networkDevices = [card.device()]
    try check(made, disks: disks, card: card)
    return made
  }

  private static func disk(_ file: URL, isReadOnly: Bool) throws -> VZStorageDeviceConfiguration {
    VZVirtioBlockDeviceConfiguration(
      attachment: try VZDiskImageStorageDeviceAttachment(url: file, readOnly: isReadOnly))
  }

  /// Looks at the finished configuration and not at what made it, right before each start. What it does not know, it refuses.
  public static func check(
    _ made: VZVirtualMachineConfiguration, disks: GuestDisks, card: SilentCard
  ) throws {
    let shared = shares(of: made)
    guard shared.isEmpty else { throw ConfigurationFault.shares(shared) }
    guard made.networkDevices.count == 1, card.isAttached(to: made.networkDevices[0]) else {
      throw ConfigurationFault.network
    }
    guard isOnly(disks, in: made.storageDevices) else { throw ConfigurationFault.storage }
    guard made.socketDevices.count == 1, made.socketDevices[0] is VZVirtioSocketDeviceConfiguration
    else { throw ConfigurationFault.link }
  }

  public static func shares(of made: VZVirtualMachineConfiguration) -> [ShareKind] {
    var found: Set<ShareKind> = []
    if !made.directorySharingDevices.isEmpty { found.insert(.folder) }
    // Nothing else of the framework carries a clipboard, and our guest has no console for any other use.
    if !made.consoleDevices.isEmpty { found.insert(.clipboard) }
    for device in made.audioDevices {
      let streams = (device as? VZVirtioSoundDeviceConfiguration)?.streams ?? []
      if streams.contains(where: { $0 is VZVirtioSoundDeviceInputStreamConfiguration }) {
        found.insert(.microphone)
      }
      if streams.isEmpty
        || streams.contains(where: { !($0 is VZVirtioSoundDeviceInputStreamConfiguration) })
      {
        found.insert(.sound)
      }
    }
    if !made.usbControllers.isEmpty { found.insert(.usb) }
    if !made.customVirtioDevices.isEmpty || !made.serialPorts.isEmpty
      || !made.memoryBalloonDevices.isEmpty
    {
      found.insert(.other)
    }
    return ShareKind.allCases.filter(found.contains)
  }

  private static func isOnly(
    _ disks: GuestDisks, in devices: [VZStorageDeviceConfiguration]
  ) -> Bool {
    let wanted = [(disks.own, false)] + (disks.helper.map { [($0, true)] } ?? [])
    guard devices.count == wanted.count else { return false }
    return zip(devices, wanted).allSatisfy { device, want in
      guard device is VZVirtioBlockDeviceConfiguration,
        let image = device.attachment as? VZDiskImageStorageDeviceAttachment
      else { return false }
      return image.url.standardizedFileURL == want.0.standardizedFileURL
        && image.isReadOnly == want.1
    }
  }
}
