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
    guard let folder = disk.map(Self.vm(in:)) else { return nil }
    let names = (try? FileManager.default.contentsOfDirectory(atPath: Disk.path(folder))) ?? []
    return names.sorted().filter { !$0.hasPrefix(".") && $0.count <= 64 }
      .map { space in
        Guest(
          space: space,
          files: GuestFolder(root: folder.appending(path: space, directoryHint: .isDirectory)))
      }
      .first { $0.files.isMade }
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
  static func used(at url: URL) -> Int? {
    var wanted = attrlist()
    wanted.bitmapcount = u_short(ATTR_BIT_MAP_COUNT)
    wanted.volattr = attrgroup_t(ATTR_VOL_INFO) | attrgroup_t(ATTR_VOL_SPACEUSED)
    // The length of the answer, and the number behind it.
    var answer = [UInt8](repeating: 0, count: 12)
    guard getattrlist(path(url), &wanted, &answer, answer.count, 0) == 0 else { return nil }
    return answer.withUnsafeBytes { bytes in
      guard bytes.loadUnaligned(as: UInt32.self) == 12 else { return nil }
      return Int(bytes.loadUnaligned(fromByteOffset: 4, as: Int64.self))
    }
  }
}

/// The processors of the guest run in a process of the system, which takes no priority from ours. So it is found by the
/// disk that it holds, and gives way to everything else on this Mac.
enum Softening {
  static let nice: Int32 = 5

  /// False while no process but `own` holds the disk.
  @Sendable static func soften(disk: URL, own: Int32) -> Bool {
    var pids = [Int32](repeating: 0, count: 64)
    let size = Int32(pids.count * MemoryLayout<Int32>.size)
    let bytes = proc_listpidspath(
      UInt32(PROC_UID_ONLY), getuid(), Disk.path(disk), 0, &pids, size)
    let found = pids.prefix(Int(max(bytes, 0)) / MemoryLayout<Int32>.size)
      .filter { $0 > 1 && $0 != own && $0 != getpid() }
    for pid in found { setpriority(PRIO_PROCESS, id_t(pid), nice) }
    return !found.isEmpty
  }
}
