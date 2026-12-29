import CryptoKit
import Darwin
import Foundation
import MacCore

/// Where the account for work keeps its things. Programs of strangers write in there, so nothing is opened through a link.
struct WorkPlace: Sendable {
  let root: String

  func folder(_ project: String) -> String { "\(root)/projects/\(project)" }
  /// What a job may only read and start: the programs of vendors, by their names.
  var programs: String { "\(root)/programs" }
  /// What the program of a vendor keeps of its sign-in.
  func signIn(_ agent: String) -> String { "\(root)/signins/\(agent)" }
  func output(_ job: String) -> String { "\(root)/output/\(job)" }
  private var trash: String { "\(root)/trash" }

  static let parts = ["in", "out", "home", "home/.local", "home/.local/bin", "tmp", "skills"]

  /// All folders that a job needs.
  func lay(_ project: String, agent: String? = nil) throws(DeskFault) {
    var all = ["projects", "programs", "output", "trash", "signins"].map { "\(root)/\($0)" }
    all.append(folder(project))
    all += Self.parts.map { "\(folder(project))/\($0)" }
    if let agent { all.append(signIn(agent)) }
    for path in all {
      guard mkdir(path, 0o700) == 0 || errno == EEXIST else { throw .failed }
      let end = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
      guard end >= 0 else { throw .failed }
      close(end)
    }
  }

  /// The folders of all other projects go at once from their place, and then from the disk.
  func keep(_ projects: [String]) {
    let there = (try? FileManager.default.contentsOfDirectory(atPath: "\(root)/projects")) ?? []
    for name in there where !projects.contains(name) {
      rename("\(root)/projects/\(name)", "\(trash)/\(UUID().uuidString)")
    }
    Thread.detachNewThread { [trash] in
      let left = (try? FileManager.default.contentsOfDirectory(atPath: trash)) ?? []
      guard !left.isEmpty else { return }
      // A program can take the right to look into its own folder away. `-P`: no link is followed.
      _ = WorkAccount.run("/bin/chmod", ["-R", "-P", "u+rwx"] + left.map { "\(trash)/\($0)" })
      _ = WorkAccount.run("/bin/rm", ["-rf", "--"] + left.map { "\(trash)/\($0)" })
    }
  }

  func dropOutput(of jobs: [String]) { for job in jobs { unlink(output(job)) } }

  /// Without the folders in it, which are not looked into.
  func files(of project: String) throws(DeskFault) -> [InsideFile] {
    let end = open(
      "\(folder(project))/out", O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
    guard end >= 0 else { return [] }
    guard let all = fdopendir(end) else {
      close(end)
      throw .failed
    }
    defer { closedir(all) }
    var found: [InsideFile] = []
    while found.count < InsideSays.mostFiles, let one = readdir(all)?.pointee {
      let name = withUnsafeBytes(of: one.d_name) {
        String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
      }
      var about = stat()
      guard name != ".", name != "..", fstatat(end, name, &about, AT_SYMLINK_NOFOLLOW) == 0 else {
        continue
      }
      let kind: InsideFile.Kind =
        switch about.st_mode & S_IFMT {
        case S_IFREG: .file
        case S_IFDIR: .folder
        case S_IFLNK: .link
        default: .other
        }
      found.append(InsideFile(name: name, kind: kind, bytes: Int(about.st_size)))
    }
    return found.sorted { $0.name < $1.name }
  }

  func reading(_ project: String, _ name: String) throws(DeskFault) -> WorkFile {
    try WorkFile(reading: "\(folder(project))/out", name)
  }
  func laying(_ project: String, _ name: String, bytes: Int, sha256: String, isProgram: Bool)
    throws(DeskFault) -> WorkFile
  {
    try lay(project)
    return try WorkFile(
      laying: isProgram ? programs : "\(folder(project))/in", name, bytes: bytes, sha256: sha256,
      mode: isProgram ? 0o500 : 0o600)
  }

  /// What a project holds on the disk, up to `most`. No link is followed.
  func size(of project: String, upTo most: Int) -> Int {
    var paths: [UnsafeMutablePointer<CChar>?] = [strdup(folder(project)), nil]
    defer { Darwin.free(paths[0]) }
    guard let tree = fts_open(&paths, FTS_PHYSICAL | FTS_NOCHDIR | FTS_XDEV, nil) else { return 0 }
    defer { fts_close(tree) }
    var sum = 0
    while sum <= most, let one = fts_read(tree)?.pointee {
      guard [FTS_F, FTS_D, FTS_SL, FTS_DEFAULT].contains(Int32(one.fts_info)),
        let about = one.fts_statp
      else { continue }
      sum += Int(about.pointee.st_blocks) * 512
    }
    return sum
  }

  /// What is still free where it all lies. Nil: nobody can say.
  func free() -> Int? {
    var about = statfs()
    guard Darwin.statfs(root, &about) == 0 else { return nil }
    return Int(clamping: about.f_bavail) * Int(about.f_bsize)
  }
}

/// One file on its way, in pieces.
final class WorkFile {
  private let end: Int32
  private let folder: Int32
  private let name: String
  private var hash = SHA256()
  private var bytes = 0
  /// Of one that is laid: what it is until all of it is there, and what all of it is.
  private var fresh: String?
  private var whole = (bytes: 0, sha256: "")

  static func isPlain(_ name: String) -> Bool {
    !name.isEmpty && name.utf8.count <= 255 && !name.hasPrefix(".")
      && !name.unicodeScalars.contains { $0 == "/" || $0.properties.generalCategory == .control }
  }

  init(reading path: String, _ name: String) throws(DeskFault) {
    guard Self.isPlain(name) else { throw .invalid }
    self.name = name
    folder = -1
    end = open("\(path)/\(name)", O_RDONLY | O_NONBLOCK | O_NOFOLLOW_ANY | O_CLOEXEC)
    guard end >= 0 else { throw errno == ENOENT ? .notFound : .invalid }
    var about = stat()
    // A second name could be one of a file that this folder is not for.
    guard fstat(end, &about) == 0, about.st_mode & S_IFMT == S_IFREG, about.st_nlink == 1 else {
      throw .invalid
    }
  }

  init(laying path: String, _ name: String, bytes: Int, sha256: String, mode: mode_t)
    throws(DeskFault)
  {
    guard Self.isPlain(name), bytes >= 0 else { throw .invalid }
    self.name = name
    folder = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
    let made = ".xinu-\(UUID().uuidString)"
    end =
      folder < 0
      ? -1 : openat(folder, made, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, mode)
    guard end >= 0 else { throw .failed }
    fresh = made
    whole = (bytes, sha256)
  }

  deinit {
    if let fresh { unlinkat(folder, fresh, 0) }
    if end >= 0 { close(end) }
    if folder >= 0 { close(folder) }
  }

  func next() throws(DeskFault) -> (data: Data, isLast: Bool) {
    guard fresh == nil, folder < 0 else { throw .conflict }
    var piece = [UInt8](repeating: 0, count: InsideSays.largestPiece)
    let count = read(end, &piece, piece.count)
    guard count >= 0 else { throw .failed }
    return (Data(piece[..<count]), count == 0)
  }

  /// With the last one it gets its name, and takes the place of a file that had it.
  func add(_ data: Data, isLast: Bool) throws(DeskFault) {
    guard let made = fresh else { throw .conflict }
    bytes += data.count
    guard bytes <= whole.bytes else { throw .invalid }
    guard Wire.send(data, to: end) else { throw errno == ENOSPC ? .tooLarge : .failed }
    hash.update(data: data)
    guard isLast else { return }
    let digest = hash.finalize().map { String(format: "%02x", $0) }.joined()
    guard bytes == whole.bytes, digest == whole.sha256 else { throw .invalid }
    guard renameat(folder, made, folder, name) == 0 else { throw .conflict }
    fresh = nil
  }
}
