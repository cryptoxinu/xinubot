import Foundation
import ObjectiveC
import Testing
import Virtualization

@testable import MacCore
@testable import OwnMac

/// The configuration of a guest as it is made, and with one thing added at a time.
@Suite("shares.none") struct ConfigurationTests {
  private let scratch: Scratch
  private let card: SilentCard
  private let disks: GuestDisks

  init() throws {
    scratch = try Scratch()
    card = try SilentCard()
    disks = GuestDisks(own: try scratch.disk("disk.img"), helper: try scratch.disk("helper.img"))
  }

  private func made() throws -> VZVirtualMachineConfiguration {
    try GuestConfiguration.make(
      platform: VZMacPlatformConfiguration(), disks: disks,
      size: GuestSize(memoryMb: 4096, cpus: 2), card: card)
  }

  /// What the check says after `change`, right before a start.
  private func fault(
    _ change: (VZVirtualMachineConfiguration) throws -> Void
  ) throws -> ConfigurationFault? {
    let made = try made()
    try change(made)
    do {
      try GuestConfiguration.check(made, disks: disks, card: card)
      return nil
    } catch let fault as ConfigurationFault { return fault }
  }

  @Test func theOneWeMakeSharesNothing() throws {
    let made = try made()
    #expect(GuestConfiguration.shares(of: made).isEmpty)
    #expect(made.memorySize == 4 << 30 && made.cpuCount == 2)
    #expect(made.storageDevices.count == 2 && made.socketDevices.count == 1)
    #expect(try fault { _ in } == nil)
  }

  @Test func eachKindAloneIsNamedAndRefused() throws {
    func sound(_ stream: VZVirtioSoundDeviceStreamConfiguration) -> VZAudioDeviceConfiguration {
      let device = VZVirtioSoundDeviceConfiguration()
      device.streams = [stream]
      return device
    }
    let kinds: [(ShareKind, (VZVirtualMachineConfiguration) -> Void)] = [
      (.folder, { $0.directorySharingDevices = [VZVirtioFileSystemDeviceConfiguration(tag: "x")] }),
      (
        .clipboard,
        {
          let port = VZVirtioConsolePortConfiguration()
          port.name = VZSpiceAgentPortAttachment.spiceAgentPortName
          port.attachment = VZSpiceAgentPortAttachment()
          let console = VZVirtioConsoleDeviceConfiguration()
          console.ports[0] = port
          $0.consoleDevices = [console]
        }
      ),
      (.sound, { $0.audioDevices = [sound(VZVirtioSoundDeviceOutputStreamConfiguration())] }),
      (.microphone, { $0.audioDevices = [sound(VZVirtioSoundDeviceInputStreamConfiguration())] }),
      (.usb, { $0.usbControllers = [VZXHCIControllerConfiguration()] }),
      (.other, { $0.customVirtioDevices = [VZCustomVirtioDeviceConfiguration()] }),
    ]
    #expect(kinds.map(\.0) == ShareKind.allCases)
    for (kind, add) in kinds { #expect(try fault(add) == .shares([kind]), "\(kind)") }
  }

  @Test func whatIsLeftOverFromTheSpikeIsRefusedToo() throws {
    #expect(
      try fault {
        $0.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
      } == .shares([.other]))
    #expect(
      try fault { $0.serialPorts = [VZVirtioConsoleDeviceSerialPortConfiguration()] }
        == .shares([.other]))
  }

  @Test func noOtherCardGetsIn() throws {
    let shared = VZVirtioNetworkDeviceConfiguration()
    shared.attachment = VZNATNetworkDeviceAttachment()
    #expect(try fault { $0.networkDevices = [shared] } == .network)
    #expect(try fault { $0.networkDevices.append(shared) } == .network)
    #expect(try fault { $0.networkDevices = [] } == .network)
    let other = try SilentCard()
    #expect(try fault { $0.networkDevices = [other.device()] } == .network)
  }

  @Test func noOtherDiskGetsIn() throws {
    func disk(_ url: URL, _ isReadOnly: Bool) throws -> VZStorageDeviceConfiguration {
      VZVirtioBlockDeviceConfiguration(
        attachment: try VZDiskImageStorageDeviceAttachment(url: url, readOnly: isReadOnly))
    }
    let other = try scratch.disk("other.img")
    #expect(try fault { $0.storageDevices.append(try disk(other, true)) } == .storage)
    #expect(try fault { $0.storageDevices[0] = try disk(other, false) } == .storage)
    let helper = try #require(disks.helper)
    #expect(try fault { $0.storageDevices[1] = try disk(helper, false) } == .storage)
    let image = try VZDiskImageStorageDeviceAttachment(url: helper, readOnly: true)
    #expect(
      try fault {
        $0.storageDevices[1] = VZUSBMassStorageDeviceConfiguration(attachment: image)
      } == .storage)
  }

  @Test func withoutTheSocketDeviceThereIsNoLink() throws {
    #expect(try fault { $0.socketDevices = [] } == .link)
  }

  /// A later macOS may offer another kind of device. Then this names it, and somebody has to decide.
  @Test func everyListOfDevicesOfTheFrameworkIsKnown() throws {
    var count: UInt32 = 0
    let list = try #require(class_copyPropertyList(VZVirtualMachineConfiguration.self, &count))
    defer { free(list) }
    let names = (0..<Int(count)).map { String(cString: property_getName(list[$0])) }
    let devices = names.filter { name in
      !name.hasPrefix("_")
        && ["Devices", "Ports", "Controllers"].contains(where: name.hasSuffix)
    }
    #expect(
      Set(devices) == [
        "audioDevices", "consoleDevices", "customVirtioDevices", "directorySharingDevices",
        "entropyDevices", "graphicsDevices", "memoryBalloonDevices", "networkDevices",
        "pointingDevices", "serialPorts", "socketDevices", "storageDevices", "usbControllers",
      ])
  }
}
