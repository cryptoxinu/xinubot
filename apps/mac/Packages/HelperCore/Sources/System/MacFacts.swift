import CoreGraphics
import Foundation
import IOKit
import IOKit.pwr_mgt
import Synchronization
import XinuProtocol

/// What the helper reads from the Mac without any permission.
public protocol MacFacts: Sendable {
  func session() -> SessionState
  func bootTime() -> Int
  func macosBuild() -> String
  func loadPerCore() -> Double
  /// Where the data lies, within the limit of its volume. Only what is free now: what macOS says for "important usage"
  /// adds files it might clear, hundreds of GB on some Macs, even beyond the limit of the volume, and is 0 for some volumes.
  func freeDiskBytes() -> Int
  /// What the whole start disk has free, when the data shares it from a volume of its own. Nil when it does not.
  func freeOutsideBytes() -> Int?
  /// How much the disk holds of which the last of the two speaks, less what macOS keeps for other volumes.
  func diskBytes() -> Int?
  /// The volume that the setup made for the data, and how it is. Nil when it made none.
  func volume() -> DataVolume.State?
  /// Nil when the Mac did not say.
  func memory() -> HostMemory?
}

public struct ThisMac: MacFacts {
  private let dataFolder: URL
  public init(dataFolder: URL) { self.dataFolder = dataFolder }

  public func session() -> SessionState {
    // It is there only for a process in a login session.
    let facts = CGSessionCopyCurrentDictionary() as? [String: Any]
    let flag = { (name: String) in facts?[name] as? Bool ?? false }
    return SessionState(
      loggedIn: flag("kCGSessionLoginDoneKey"), onConsole: flag("kCGSSessionOnConsoleKey"),
      // Without a session nothing on the screen can be used, which is what a lock means here.
      locked: facts == nil || flag("CGSSessionScreenIsLocked"),
      displayOn: CGDisplayIsAsleep(CGMainDisplayID()) == 0, lidClosed: lidClosed())
  }

  private func lidClosed() -> Bool? {
    let root = IOServiceGetMatchingService(
      kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
    guard root != 0 else { return nil }
    defer { IOObjectRelease(root) }
    return IORegistryEntryCreateCFProperty(
      root, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? Bool
  }

  public func bootTime() -> Int {
    var time = timeval()
    var size = MemoryLayout<timeval>.size
    sysctlbyname("kern.boottime", &time, &size, nil, 0)
    return time.tv_sec * 1000
  }

  public func macosBuild() -> String {
    var size = 0
    sysctlbyname("kern.osversion", nil, &size, nil, 0)
    guard size > 1 else { return "" }
    var bytes = [UInt8](repeating: 0, count: size)
    sysctlbyname("kern.osversion", &bytes, &size, nil, 0)
    return String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
  }

  public func loadPerCore() -> Double {
    var load = [0.0]
    getloadavg(&load, 1)
    return load[0] / Double(ProcessInfo.processInfo.activeProcessorCount)
  }

  /// Before the first start the folder is not there yet; then the nearest one above it answers.
  private var place: URL {
    var place = dataFolder.standardizedFileURL
    while place.pathComponents.count > 1, (try? place.checkResourceIsReachable()) != true {
      place.deleteLastPathComponent()
    }
    return place
  }

  public func freeDiskBytes() -> Int {
    Self.facts(of: place.path(percentEncoded: false)).map(Self.free) ?? 0
  }

  public func freeOutsideBytes() -> Int? {
    outside()?.free
  }

  public func diskBytes() -> Int? {
    if let outside = outside() { return outside.size }
    return Self.facts(of: place.path(percentEncoded: false)).map(Self.size)
  }

  /// The start disk, when the data shares it from a volume of its own.
  private func outside() -> (free: Int, size: Int)? {
    guard let data = Self.volume(of: place.path(percentEncoded: false)),
      let start = Self.volume(of: "/System/Volumes/Data"),
      data.device != start.device, data.disk == start.disk
    else { return nil }
    return (Self.free(start.facts), Self.size(start.facts))
  }

  public func volume() -> DataVolume.State? { DataVolume()?.state() }

  private static func facts(of path: String) -> statfs? {
    var facts = statfs()
    return statfs(path, &facts) == 0 ? facts : nil
  }

  private static func free(_ facts: statfs) -> Int {
    Int(clamping: facts.f_bavail) * Int(facts.f_bsize)
  }
  private static func size(_ facts: statfs) -> Int {
    Int(clamping: facts.f_blocks) * Int(facts.f_bsize)
  }

  /// `disk` is the container that volumes share: `/dev/disk3` of `/dev/disk3s5`.
  private static func volume(of path: String) -> (device: String, disk: Substring, facts: statfs)? {
    guard let facts = Self.facts(of: path) else { return nil }
    let device = withUnsafeBytes(of: facts.f_mntfromname) {
      String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
    }
    guard let disk = device.prefixMatch(of: #/\/dev\/disk[0-9]+/#)?.output else { return nil }
    return (device, disk, facts)
  }

  public func memory() -> HostMemory? {
    var facts = vm_statistics64()
    var count = mach_msg_type_number_t(
      MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
    let host = mach_host_self()
    defer { mach_port_deallocate(mach_task_self_, host) }
    let answer = withUnsafeMutablePointer(to: &facts) { pointer in
      pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        host_statistics64(host, HOST_VM_INFO64, $0, &count)
      }
    }
    var pressure: Int32 = 0
    var size = MemoryLayout<Int32>.size
    guard answer == KERN_SUCCESS,
      sysctlbyname("kern.memorystatus_vm_pressure_level", &pressure, &size, nil, 0) == 0
    else { return nil }
    let page = Int(getpagesize())
    // The file cache is given back at once when others need it. What was read ahead is in both counts, so it is taken off.
    let free =
      Int(facts.free_count) - Int(facts.speculative_count) + Int(facts.external_page_count)
      + Int(facts.purgeable_count)
    return HostMemory(
      freeBytes: max(0, free) * page,
      pressure: Int(pressure), swappedOutBytes: Int(clamping: facts.swapouts) * page)
  }
}

/// Keeps the Mac from idle sleep, for a time.
public protocol SleepBlocking: Sendable {
  /// Nil when macOS refused.
  func block(_ name: String, seconds: Int) -> UInt32?
  func release(_ id: UInt32)
}

public struct SystemSleepBlock: SleepBlocking {
  public init() {}
  public func block(_ name: String, seconds: Int) -> UInt32? {
    var id: IOPMAssertionID = 0
    let status = IOPMAssertionCreateWithDescription(
      kIOPMAssertPreventUserIdleSystemSleep as CFString, name as CFString, nil, nil, nil,
      CFTimeInterval(seconds), kIOPMAssertionTimeoutActionRelease as CFString, &id)
    return status == kIOReturnSuccess ? id : nil
  }
  public func release(_ id: UInt32) { IOPMAssertionRelease(id) }
}

/// One hold for each reason. Each ends with its time, and all of them with the channel.
final class KeepAwake: Sendable {
  private let system: any SleepBlocking
  private let holds = Mutex<[String: UInt32]>([:])
  init(_ system: any SleepBlocking) { self.system = system }

  func set(_ on: Bool, reason: String, seconds: Int) -> Bool {
    holds.withLock { holds in
      // The new one first, so that the Mac cannot fall asleep between the two.
      let new = on && seconds > 0 ? system.block("Xinu Bot \(reason)", seconds: seconds) : nil
      if let old = holds[reason] { system.release(old) }
      holds[reason] = new
      return new != nil
    }
  }

  func end() {
    holds.withLock { holds in
      holds.values.forEach(system.release)
      holds = [:]
    }
  }
}
