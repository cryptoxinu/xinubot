import Darwin
import Foundation
import MacCore
import XinuProtocol

/// Where the bot's Mac of this installation lies, if it has one. While its volume is not open nothing is looked for
/// elsewhere.
struct MachinePlace: Equatable {
  let kind: VmHost.Place
  /// The folder that `vm/` lies in.
  let disk: URL?

  struct Guest {
    let space: String
    let files: GuestFolder
  }

  static func vm(in disk: URL) -> URL { disk.appending(path: "vm", directoryHint: .isDirectory) }

  /// The one that was made here. What a making has left that was cut short is none.
  var guest: Guest? {
    spaces.first {
      switch $0.files.state {
      case .complete, .damaged: true
      case .absent, .unfinished, .unpublished: false
      }
    }
  }

  /// Where a guest may run: the one that stands, and one that is being made.
  var disks: [URL] {
    spaces.flatMap { [$0.files.live, $0.files.fresh] }.map { $0.appending(path: GuestFolder.disk) }
  }

  private var spaces: [Guest] {
    guard let folder = disk.map(Self.vm(in:)) else { return [] }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: Disk.path(folder))) ?? []
    return names.sorted().filter { !$0.hasPrefix(".") && $0.count <= 64 }
      .map { space in
        Guest(
          space: space,
          files: GuestFolder(root: folder.appending(path: space, directoryHint: .isDirectory)))
      }
  }
}

/// What the system says about a volume. Nil when it says nothing.
enum Disk {
  /// Where the data of every account lies.
  static let start = URL(filePath: "/System/Volumes/Data", directoryHint: .isDirectory)

  static func path(_ url: URL) -> String { url.path(percentEncoded: false) }

  static func free(at url: URL) -> Int? {
    var facts = statfs()
    guard statfs(path(url), &facts) == 0 else { return nil }
    return Int(clamping: facts.f_bavail) * Int(facts.f_bsize)
  }

  /// What the volume holds itself: `statfs` counts the volumes beside it too.
  static func used(at url: URL) -> Int? { fact(ATTR_VOL_SPACEUSED, of: url) }

  /// What the volume holds and may still take, within its limit.
  static func size(at url: URL) -> Int? {
    guard let used = used(at: url), let free = free(at: url) else { return nil }
    return used + free
  }

  /// What macOS keeps for the volume, also of what it holds. `statfs` of the volumes beside it does not count it as free.
  static func reserved(at url: URL) -> Int? { fact(ATTR_VOL_RESERVED_SIZE, of: url) }

  private static func fact(_ one: some BinaryInteger, of url: URL) -> Int? {
    var wanted = attrlist()
    wanted.bitmapcount = u_short(ATTR_BIT_MAP_COUNT)
    wanted.volattr = attrgroup_t(ATTR_VOL_INFO) | attrgroup_t(one)
    // The length of the answer, and the number behind it.
    var answer = [UInt8](repeating: 0, count: 12)
    guard getattrlist(path(url), &wanted, &answer, answer.count, 0) == 0 else { return nil }
    return answer.withUnsafeBytes { bytes in
      guard bytes.loadUnaligned(as: UInt32.self) == 12 else { return nil }
      return Int(bytes.loadUnaligned(fromByteOffset: 4, as: Int64.self))
    }
  }
}

/// The guest runs in a process of the system, which takes no priority from ours and is in none of our records. So it is
/// found by the disk that it holds.
enum GuestProcess {
  static let nice: Int32 = 5
  /// The program of the framework that a guest runs in.
  static let program = "com.apple.Virtualization.VirtualMachine"

  /// It gives way to everything else on this Mac. False while no process but `own` holds the disk.
  @Sendable static func soften(disk: URL, own: Int32) -> Bool {
    let found = holders(of: disk).filter { $0 != own }
    for pid in found { setpriority(PRIO_PROCESS, id_t(pid), nice) }
    return !found.isEmpty
  }

  /// Those of the framework. Somebody who only reads the file is none, and is never signalled.
  @Sendable static func machines(on disk: URL) -> [Int32] { machines(on: disk, program: program) }
  static func machines(on disk: URL, program: String) -> [Int32] {
    holders(of: disk).filter { name($0) == program }
  }

  private static func holders(of disk: URL) -> [Int32] {
    var pids = [Int32](repeating: 0, count: 64)
    let size = Int32(pids.count * MemoryLayout<Int32>.size)
    let bytes = proc_listpidspath(
      UInt32(PROC_UID_ONLY), getuid(), Disk.path(disk), 0, &pids, size)
    return pids.prefix(Int(max(bytes, 0)) / MemoryLayout<Int32>.size)
      .filter { $0 > 1 && $0 != getpid() }
  }

  private static func name(_ pid: Int32) -> String? {
    var bytes = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(pid, &bytes, UInt32(bytes.count)) > 0 else { return nil }
    let path = String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    return path.split(separator: "/").last.map(String.init)
  }
}
