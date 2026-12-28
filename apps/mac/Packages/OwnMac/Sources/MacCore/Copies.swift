import Darwin
import Foundation

/// `beforeRun` is taken once runs work in the guest (L60b).
public enum CopyName: String, CaseIterable, Codable, Sendable {
  case setup
  case beforeRun = "before_run"
}

public enum CopyFault: Error, Equatable {
  /// A file of the set is missing, or is something else than a file.
  case notWhole
  case system(String, Int32)
}

/// The files of one guest: `live/` is what it runs on, `copies/<name>/` what it can go back to. A set is all that starts
/// together. It is made under another name and takes its place in one step, so whoever looks finds the old set or the new one.
/// The guest is off, or stands still, while anything here is called.
public struct GuestFolder: Sendable {
  public static let disk = "disk.img"
  public static let startStorage = "aux.img"
  /// The model and the identity of the machine.
  public static let machine = "machine.json"
  static let parts = [disk, startStorage, machine]
  private static let unfinished = ".new-"
  private static let gone = ".deleting-"

  /// `unpublished`: the guest was made whole and only its last steps are missing. `sweep` does them.
  public enum State: Equatable, Sendable {
    case absent, unfinished, unpublished, damaged, complete
  }

  public var state: State {
    if isMade { return .complete }
    if isUnpublished { return .unpublished }
    var info = stat()
    guard lstat(path(root), &info) == 0 else { return errno == ENOENT ? .absent : .damaged }
    guard info.st_mode & S_IFMT == S_IFDIR,
      let names = try? FileManager.default.contentsOfDirectory(atPath: path(root)),
      names.allSatisfy({ $0 == fresh.lastPathComponent || $0 == image.lastPathComponent })
    else { return .damaged }
    return .unfinished
  }

  /// `finish` alone makes the folder of the copies before there is a live set, and only of a guest that is whole and off.
  private var isUnpublished: Bool {
    let ours = [fresh, image, copies].map(\.lastPathComponent)
    let setup = CopyName.setup.rawValue
    return !exists(live) && isWhole(fresh) && isFolder(copies)
      && holdsOnly(ours, root) && holdsOnly([setup, Self.unfinished + setup], copies)
  }

  public let root: URL
  public var live: URL { root.appending(path: "live", directoryHint: .isDirectory) }
  /// Is called after each step, in tests only.
  var step: (@Sendable (String) throws -> Void)?

  public init(root: URL) { self.root = root }

  public func folder(of copy: CopyName) -> URL {
    copies.appending(path: copy.rawValue, directoryHint: .isDirectory)
  }
  private var copies: URL { root.appending(path: "copies", directoryHint: .isDirectory) }

  /// The copies that are whole.
  public var kept: [CopyName] { CopyName.allCases.filter { isWhole(folder(of: $0)) } }

  /// The guest stands: it was made, and nothing of what starts together is missing.
  public var isMade: Bool { isWhole(live) }

  /// The macOS that it was made with. Nil when nobody can say.
  public var os: String? {
    let file = try? Data(contentsOf: live.appending(path: Self.machine))
    return file.flatMap { try? JSONDecoder().decode(MachineIdentity.self, from: $0) }?.os
  }

  // The observation travels with the live set. An atomic Set Back discards it with that set.
  private var observation: URL { live.appending(path: ".running-os") }

  public var runningOS: String? {
    (try? String(contentsOf: observation, encoding: .utf8)) ?? os
  }

  public func observe(_ version: String) throws {
    if runningOS != version { try Data(version.utf8).write(to: observation, options: .atomic) }
  }

  /// Whether this macOS inside may run here. Of an image Apple's framework says so itself, also of one that is newer than this
  /// Mac, and the guest was made only then (L60 rule 4). It cannot be asked about a macOS that updated itself inside. Only there
  /// the versions are compared: it is not newer than the one that the guest was made with, nor than this Mac's.
  public func mayRun(_ version: String, on host: OperatingSystemVersion) -> Bool {
    guard let inside = Self.numbers(version) else { return false }
    let known: [[Int]?] = [
      [host.majorVersion, host.minorVersion, host.patchVersion], os.flatMap(Self.numbers),
    ]
    return known.contains { $0.map { !$0.lexicographicallyPrecedes(inside) } ?? false }
  }

  private static func numbers(_ version: String) -> [Int]? {
    let parts = version.split(separator: ".", omittingEmptySubsequences: false)
    guard (1...3).contains(parts.count),
      parts.allSatisfy({
        (1...6).contains($0.count) && $0.utf8.allSatisfy { (48...57).contains($0) }
      })
    else { return nil }
    return parts.compactMap { Int($0) } + Array(repeating: 0, count: 3 - parts.count)
  }

  /// What the live files hold on the disk, with the blocks that a copy shares.
  public var held: Int {
    Self.parts.reduce(0) { sum, part in
      var info = stat()
      guard lstat(path(live.appending(path: part)), &info) == 0 else { return sum }
      return sum + Int(info.st_blocks) * 512
    }
  }

  /// How long the disk is that it works on: what it may grow to. A new one can be longer than those that were made before.
  /// Nil when there is none.
  public var diskBytes: Int? {
    var info = stat()
    guard lstat(path(live.appending(path: Self.disk)), &info) == 0 else { return nil }
    return Int(info.st_size)
  }

  /// The length of a new disk, 50 GiB at least. Nobody can change it later, so on a volume of its own it gets all of that but
  /// what the copies may hold and what always stays free, in whole GiB. It is a sparse file and takes only what is written.
  public static func newDiskBytes(onVolumeOf bytes: Int?) -> Int {
    guard let bytes else { return leastDisk }
    let whole = 1 << 30
    return max(leastDisk, (bytes - besideDisk) / whole * whole)
  }
  static let leastDisk = 53_687_091_200
  /// 8 GB for the copies and 2 that stay free, as the daemon reckons.
  static let besideDisk = 10_000_000_000

  /// Where a guest is made. Until it is whole, nobody takes it for one.
  public var fresh: URL {
    root.appending(path: Self.unfinished + live.lastPathComponent, directoryHint: .isDirectory)
  }
  /// Apple's image, for as long as the guest is made from it.
  public var image: URL { root.appending(path: Self.unfinished + "image.ipsw") }

  /// Before a guest is made. What an earlier making has left is removed, and a guest that stands is never touched.
  public func begin() throws {
    let before = state
    guard before == .absent || before == .unfinished else {
      throw CopyFault.system("begin", EEXIST)
    }
    try reserve()
    try clean()
    try makeFolder(fresh)
  }

  /// The guest is made and off. Its copy `setup` comes first, so a guest that stands always has one. Cut short, it can be
  /// called once more.
  public func finish() throws {
    guard isWhole(fresh), !exists(live) else { throw CopyFault.notWhole }
    if exists(image) { try FileManager.default.removeItem(at: image) }
    for part in Self.parts { try settle(fresh.appending(path: part)) }
    try makeFolder(copies)
    try replace(folder(of: .setup), with: fresh)
    try step?("copied")
    try call("rename", renamex_np(path(fresh), path(live), UInt32(RENAME_EXCL)))
    try settle(root)
  }

  /// The guest with everything that belongs to it. It gets another name first, so half of one is never taken for one.
  public func delete(removeLogin: (String) throws -> Void = { _ in }) throws {
    var info = stat()
    guard lstat(path(root), &info) == 0 else {
      let error = errno
      if error == ENOENT { return }
      throw CopyFault.system("lstat", error)
    }
    let vm = root.deletingLastPathComponent()
    let gone = vm.appending(
      path: Self.gone + root.lastPathComponent, directoryHint: .isDirectory)
    try call("rename", renamex_np(path(root), path(gone), UInt32(RENAME_EXCL)))
    try settle(vm)
    try step?("renamed")
    try removeLogin(root.lastPathComponent)
    try FileManager.default.removeItem(at: gone)
    try settle(vm)
  }

  /// The empty folder, before anything is made in it.
  public func reserve(exclusive: Bool = false) throws {
    try makeFolder(root.deletingLastPathComponent())
    if exclusive {
      try call("mkdir", mkdir(path(root), 0o700))
    } else {
      try makeFolder(root)
    }
  }

  /// What was cut short in the folder of the guests: a delete, a copy, or the making of a guest that never stood. Gives the
  /// names of those guests. One that was made whole gets its last steps. One that stands, or that somebody has damaged, is
  /// left alone.
  @discardableResult
  public static func sweep(
    _ vm: URL, removeLogin: (String) throws -> Void = { _ in }
  ) throws -> [String] {
    let path = vm.path(percentEncoded: false)
    guard FileManager.default.fileExists(atPath: path) else { return [] }
    var spaces: [String] = []
    for name in try FileManager.default.contentsOfDirectory(atPath: path) {
      let place = vm.appending(path: name, directoryHint: .isDirectory)
      if name.hasPrefix(gone) {
        let space = String(name.dropFirst(gone.count))
        guard !FileManager.default.fileExists(atPath: vm.appending(path: space).path()) else {
          throw CopyFault.system("delete", EEXIST)
        }
        try removeLogin(space)
        try FileManager.default.removeItem(at: place)
        spaces.append(space)
      } else if name.hasPrefix(".gone-") {
        // Legacy deletions did not record a space.
        try FileManager.default.removeItem(at: place)
      } else if !name.hasPrefix(".") {
        let guest = GuestFolder(root: place)
        switch guest.state {
        case .unfinished:
          try guest.delete(removeLogin: removeLogin)
          spaces.append(name)
        case .unpublished: try guest.finish()
        case .complete: try guest.clean()
        case .absent, .damaged: break
        }
      }
    }
    return spaces
  }

  /// Shares every unchanged block with the live disk, so it is taken at once and holds next to nothing at first.
  public func take(_ name: CopyName) throws {
    try makeFolder(copies)
    try replace(folder(of: name), with: live)
  }

  /// Everything in the guest since that copy is lost. The copy stays.
  public func goBack(to name: CopyName) throws { try replace(live, with: folder(of: name)) }

  /// What a step that was cut short has left. Called before anything else is done with the guest.
  public func clean() throws {
    for folder in [root, copies] {
      let names = (try? FileManager.default.contentsOfDirectory(atPath: path(folder))) ?? []
      for name in names where name.hasPrefix(Self.unfinished) {
        try FileManager.default.removeItem(at: folder.appending(path: name))
      }
    }
  }

  private func replace(_ old: URL, with source: URL) throws {
    guard isWhole(source) else { throw CopyFault.notWhole }
    let parent = old.deletingLastPathComponent()
    let new = parent.appending(
      path: Self.unfinished + old.lastPathComponent, directoryHint: .isDirectory)
    if exists(new) { try FileManager.default.removeItem(at: new) }
    try makeFolder(new)
    for part in Self.parts {
      let made = new.appending(path: part)
      // Never a full copy: where blocks cannot be shared, there is no room for one.
      try call("clonefile", clonefile(path(source.appending(path: part)), path(made), 0))
      try settle(made)
      try step?(part)
    }
    try settle(new)
    if exists(old) {
      try call("swap", renamex_np(path(new), path(old), UInt32(RENAME_SWAP)))
      try settle(parent)
      try step?("swapped")
      try FileManager.default.removeItem(at: new)
    } else {
      try call("rename", renamex_np(path(new), path(old), UInt32(RENAME_EXCL)))
      try settle(parent)
    }
  }

  private func isWhole(_ folder: URL) -> Bool {
    Self.parts.allSatisfy { part in
      var info = stat()
      return lstat(path(folder.appending(path: part)), &info) == 0
        && info.st_mode & S_IFMT == S_IFREG
    }
  }

  private func isFolder(_ url: URL) -> Bool {
    var info = stat()
    return lstat(path(url), &info) == 0 && info.st_mode & S_IFMT == S_IFDIR
  }

  private func holdsOnly(_ names: [String], _ folder: URL) -> Bool {
    let there = try? FileManager.default.contentsOfDirectory(atPath: path(folder))
    return there?.allSatisfy(names.contains) ?? false
  }

  private func exists(_ url: URL) -> Bool {
    var info = stat()
    return lstat(path(url), &info) == 0
  }

  private func makeFolder(_ url: URL) throws {
    guard mkdir(path(url), 0o700) != 0, errno != EEXIST else { return }
    throw CopyFault.system("mkdir", errno)
  }

  /// Waits until it is on the disk itself, so that a power cut leaves no set with a hole.
  private func settle(_ url: URL) throws {
    let opened = open(path(url), O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
    try call("open", min(opened, 0))
    defer { close(opened) }
    if fcntl(opened, F_FULLFSYNC) < 0 { try call("sync", fsync(opened)) }
  }

  private func call(_ name: String, _ result: Int32) throws {
    if result < 0 { throw CopyFault.system(name, errno) }
  }

  /// Without the slash at the end of a folder, which would follow a link.
  private func path(_ url: URL) -> String {
    let path = url.path(percentEncoded: false)
    return path.hasSuffix("/") ? String(path.dropLast()) : path
  }
}
