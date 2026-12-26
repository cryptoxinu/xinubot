import AppKit
import Virtualization

/// The parts that never change between two starts of one guest.
struct Parts {
  let folder: URL
  var disk: URL { folder.appending(path: "disk.img") }
  var aux: URL { folder.appending(path: "aux.img") }
  var model: URL { folder.appending(path: "model.bin") }
  var identity: URL { folder.appending(path: "identity.bin") }
  var state: URL { folder.appending(path: "state.bin") }
  var control: URL { folder.appending(path: "control") }
  var sharing: URL { folder.appending(path: "sharing") }

  func platform() throws -> VZMacPlatformConfiguration {
    let platform = VZMacPlatformConfiguration()
    guard let hardware = VZMacHardwareModel(dataRepresentation: try Data(contentsOf: model)),
      let machine = VZMacMachineIdentifier(dataRepresentation: try Data(contentsOf: identity))
    else { throw CocoaError(.fileReadCorruptFile) }
    platform.hardwareModel = hardware
    platform.machineIdentifier = machine
    platform.auxiliaryStorage = VZMacAuxiliaryStorage(url: aux)
    return platform
  }

  /// No shared folder, clipboard, sound, camera, microphone or USB device is ever added here.
  func configuration(memoryMb: UInt64, cpus: Int, seed: URL?, card: Card?) throws -> VZVirtualMachineConfiguration {
    let c = VZVirtualMachineConfiguration()
    c.bootLoader = VZMacOSBootLoader()
    c.platform = try platform()
    c.cpuCount = cpus
    c.memorySize = memoryMb << 20
    let screen = VZMacGraphicsDeviceConfiguration()
    screen.displays = [VZMacGraphicsDisplayConfiguration(widthInPixels: Screen.width, heightInPixels: Screen.height, pixelsPerInch: 80)]
    c.graphicsDevices = [screen]
    c.keyboards = [option("--keyboard") == "mac" ? VZMacKeyboardConfiguration() : VZUSBKeyboardConfiguration()]
    c.pointingDevices = [VZUSBScreenCoordinatePointingDeviceConfiguration()]
    c.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]
    c.socketDevices = [VZVirtioSocketDeviceConfiguration()]
    c.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
    var disks: [VZStorageDeviceConfiguration] = [
      VZVirtioBlockDeviceConfiguration(
        attachment: try VZDiskImageStorageDeviceAttachment(url: disk, readOnly: false))
    ]
    if let seed {
      disks.append(
        VZVirtioBlockDeviceConfiguration(
          attachment: try VZDiskImageStorageDeviceAttachment(url: seed, readOnly: true)))
    }
    c.storageDevices = disks
    if let card { c.networkDevices = [card.configuration] }
    try c.validate()
    return c
  }
}

/// A network card that leads nowhere: every frame of the guest ends here and is counted. Nothing is answered.
final class Card {
  let configuration = VZVirtioNetworkDeviceConfiguration()
  private let ours: Int32
  private let guest: FileHandle
  private(set) var seen: [String: Int] = [:]
  private let source: DispatchSourceRead

  init() {
    var pair: [Int32] = [0, 0]
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &pair) == 0 else { fail("socketpair \(errno)") }
    for fd in pair {
      var size: Int32 = 1 << 20
      setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &size, 4)
      var send: Int32 = 1 << 18
      setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &send, 4)
    }
    ours = pair[0]
    guest = FileHandle(fileDescriptor: pair[1], closeOnDealloc: true)
    configuration.attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: guest)
    _ = fcntl(ours, F_SETFL, O_NONBLOCK)
    source = DispatchSource.makeReadSource(fileDescriptor: ours, queue: .main)
    source.setEventHandler { [unowned self] in
      var frame = [UInt8](repeating: 0, count: 65536)
      while true {
        let n = read(ours, &frame, frame.count)
        if n <= 0 { break }
        seen[Card.name(frame, n), default: 0] += 1
      }
    }
    source.resume()
  }

  static func name(_ f: [UInt8], _ n: Int) -> String {
    guard n >= 34 else { return "short" }
    let kind = Int(f[12]) << 8 | Int(f[13])
    switch kind {
    case 0x0806: return "arp for \(f[38..<42].map { String($0) }.joined(separator: "."))"
    case 0x86DD: return "ip6 next \(f[20])"
    case 0x0800:
      let to = f[30..<34].map { String($0) }.joined(separator: ".")
      let port = n >= 38 ? Int(f[36]) << 8 | Int(f[37]) : 0
      return "ip4 protocol \(f[23]) to \(to):\(port)"
    default: return String(format: "type %04x", kind)
    }
  }
}

@MainActor final class Creator {
  let parts: Parts, image: URL
  var machine: VZVirtualMachine!, installer: VZMacOSInstaller!, watch: NSKeyValueObservation?
  init(folder: URL, image: URL) { parts = Parts(folder: folder); self.image = image }

  func begin() {
    VZMacOSRestoreImage.load(from: image) { result in
      DispatchQueue.main.async {
        do { try self.install(result.get()) } catch { fail("\(error as NSError)") }
      }
    }
  }

  private func install(_ restore: VZMacOSRestoreImage) throws {
    guard let need = restore.mostFeaturefulSupportedConfiguration else { fail("this Mac cannot run the image") }
    let files = FileManager.default
    try files.createDirectory(at: parts.folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    try need.hardwareModel.dataRepresentation.write(to: parts.model)
    try VZMacMachineIdentifier().dataRepresentation.write(to: parts.identity)
    _ = try VZMacAuxiliaryStorage(creatingStorageAt: parts.aux, hardwareModel: need.hardwareModel, options: [])
    let disk = open(parts.disk.path, O_RDWR | O_CREAT | O_EXCL, 0o600)
    guard disk >= 0, ftruncate(disk, 50 << 30) == 0 else { fail("disk \(errno)") }
    close(disk)
    let memory = max(4096, need.minimumSupportedMemorySize >> 20)
    let c = try parts.configuration(memoryMb: memory, cpus: max(4, need.minimumSupportedCPUCount), seed: nil, card: nil)
    machine = VZVirtualMachine(configuration: c)
    installer = VZMacOSInstaller(virtualMachine: machine, restoringFromImageAt: image)
    nonisolated(unsafe) var last = -1
    watch = installer.progress.observe(\.fractionCompleted) { p, _ in
      let now = Int(p.fractionCompleted * 20)
      if now != last { last = now; say("installed \(now * 5) percent") }
    }
    say("installing with \(memory) MB")
    installer.install { result in
      if case .failure(let error) = result { fail("\(error as NSError)") }
      say("created")
      exit(0)
    }
  }
}
