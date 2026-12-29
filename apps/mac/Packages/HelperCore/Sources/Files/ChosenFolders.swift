import CryptoKit
import Darwin
import Foundation
import XinuProtocol

/// Only the host window may change this set. The daemon holds the owner's separate signature for a space.
public struct ChosenFolders: NamespaceHandling {
  struct Choice: Codable, Sendable, Equatable {
    let info: FolderInfo
    let device: dev_t
    let inode: ino_t
  }
  private let state: StateBox
  private let closed = HelperFailure(.permissionMissing, "Choose this folder in Xinu Host.")
  private let changed = HelperFailure(.conflict, "This file changed. Read it again.")
  public init(state: StateBox) { self.state = state }

  public var choices: [FolderInfo] { state.now.chosenFolders?.map(\.info) ?? [] }

  @discardableResult public func choose(_ url: URL, changing: Bool) throws -> FolderInfo {
    var path = url.path(percentEncoded: false)
    if path.hasSuffix("/") { path.removeLast() }
    _ = try OwnerFiles.absolute(path)
    guard path != "/", safe(path), !path.hasSuffix("/") else { throw closed }
    let root = try opened(path)
    guard root.facts.st_mode & S_IFMT == S_IFDIR else { throw closed }
    let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    let id = "fld_" + String((0..<26).map { _ in alphabet.randomElement()! })
    let info = FolderInfo(folderId: id, path: path, access: changing ? .write : .read)
    try state.change {
      var choices = $0.chosenFolders ?? []
      choices.removeAll { $0.info.path == path }
      choices.append(Choice(info: info, device: root.facts.st_dev, inode: root.facts.st_ino))
      $0.chosenFolders = choices
      $0.switches.insert("files")
    }
    return info
  }

  public func remove(_ id: FolderId) throws {
    try state.change { $0.chosenFolders?.removeAll { $0.info.folderId == id } }
  }

  private func safe(_ path: String) -> Bool {
    let lower = path.lowercased()
    return !lower.split(separator: "/").contains {
      $0.hasPrefix(".") || $0 == "library" || $0 == "xinubot" || $0 == "xinu host.app"
        || $0 == "xinu bot.app"
    }
      && !lower.hasPrefix("/etc/") && !lower.hasPrefix("/private/etc/")
      && !lower.hasPrefix("/private/var/db/")
  }

  private struct Opened {
    let handle: FileHandle
    let facts: stat
    var folder: Bool { facts.st_mode & S_IFMT == S_IFDIR }
    var version: String {
      let m = facts.st_mtimespec
      let c = facts.st_ctimespec
      let key =
        "\(facts.st_dev):\(facts.st_ino):\(facts.st_size):\(m.tv_sec):\(m.tv_nsec):\(c.tv_sec):\(c.tv_nsec)"
      return SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    var modified: Int {
      max(0, Int(facts.st_mtimespec.tv_sec) * 1000 + Int(facts.st_mtimespec.tv_nsec) / 1_000_000)
    }
  }

  /// Darwin checks every component in one open, also if a link was put in the middle since the panel closed.
  private func opened(_ path: String) throws -> Opened {
    let fd = Darwin.open(path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
    guard fd >= 0 else {
      if errno == ENOENT { throw HelperFailure(.notFound, "This file is gone.") }
      throw closed
    }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var s = stat()
    guard fstat(fd, &s) == 0, s.st_flags & UInt32(UF_HIDDEN) == 0,
      s.st_mode & S_IFMT == S_IFDIR || (s.st_mode & S_IFMT == S_IFREG && s.st_nlink == 1)
    else { throw closed }
    return Opened(handle: handle, facts: s)
  }

  private func path(_ place: Place, writing: Bool = false) throws -> String {
    let now = state.now
    guard now.switches.contains("files"),
      let choice = now.chosenFolders?.first(where: { $0.info.folderId == place.folderId }),
      !writing || choice.info.access == .write
    else { throw closed }
    let root = try opened(choice.info.path)
    guard root.folder, root.facts.st_dev == choice.device, root.facts.st_ino == choice.inode else {
      throw closed
    }
    if place.relPath.isEmpty && !writing { return choice.info.path }
    let path = try OwnerFiles.absolute(choice.info.path + "/" + place.relPath)
    guard safe(path) else { throw closed }
    // The daemon cannot inspect Finder flags here. A hidden parent hides the file too.
    var parent = choice.info.path
    for component in place.relPath.split(separator: "/").dropLast() {
      parent += "/" + String(component)
      guard try opened(parent).folder else { throw closed }
    }
    return path
  }

  private func data(_ file: Opened) throws -> Data {
    guard !file.folder, file.facts.st_size <= 50 * 1024 * 1024 else { throw closed }
    let bytes = try file.handle.read(upToCount: Int(file.facts.st_size) + 1) ?? Data()
    guard bytes.count == file.facts.st_size else { throw changed }
    return bytes
  }

  private func digest(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    try await OwnerFiles().answer { _ in try run(method, params) }
  }

  private func run(_ method: HelperMethod, _ params: JSONValue) throws -> JSONValue {
    switch method {
    case .filesList:
      let p = try fromJSON(FileListParams.self, params)
      guard let place = p.place else {
        let live = choices.filter {
          (try? path(Place(folderId: $0.folderId, relPath: ""))) == $0.path
        }
        return try jsonValue(FileListResult(folders: live))
      }
      return try list(place, depth: p.depth ?? 1, limit: p.limit ?? 200, offset: p.offset ?? 0)
    case .filesStat:
      let p = try fromJSON(FileStatParams.self, params)
      let file = try opened(path(p.place))
      return try jsonValue(
        FileStat(
          kind: file.folder ? "folder" : "file", size: Int(file.facts.st_size),
          modifiedAt: file.modified, version: file.version, mode: Int(file.facts.st_mode & 0o777)))
    case .filesRead:
      let p = try fromJSON(FileReadParams.self, params)
      let bytes = try data(opened(path(p.place)))
      guard p.offset >= 0, p.offset <= bytes.count, (1...2_097_152).contains(p.length) else {
        throw changed
      }
      return try jsonValue(
        FileReadResult(
          data: bytes.dropFirst(p.offset).prefix(p.length).base64EncodedString(), size: bytes.count,
          sha256: digest(bytes)))
    case .filesMove:
      let p = try fromJSON(FileMoveParams.self, params)
      let from = try path(p.from, writing: true)
      let to = try path(p.to, writing: true)
      guard !(try opened(from)).folder,
        renamex_np(from, to, UInt32(RENAME_EXCL) | UInt32(RENAME_NOFOLLOW_ANY)) == 0
      else { throw changed }
    case .filesTrash:
      let p = try fromJSON(FileStatParams.self, params)
      let name = try path(p.place, writing: true)
      guard !(try opened(name)).folder else { throw closed }
      // Keep the same no-link, no-replace guarantee all the way into the system Trash.
      let url = URL(filePath: name)
      let trash = try FileManager.default.url(
        for: .trashDirectory, in: .userDomainMask, appropriateFor: url, create: false)
      let destination = trash.appending(path: url.lastPathComponent).path(percentEncoded: false)
      let flags = UInt32(RENAME_EXCL) | UInt32(RENAME_NOFOLLOW_ANY)
      if renamex_np(name, destination, flags) != 0 {
        guard errno == EEXIST else { throw changed }
        let another = trash.appending(path: UUID().uuidString + "-" + url.lastPathComponent).path(
          percentEncoded: false)
        guard renamex_np(name, another, flags) == 0 else { throw changed }
      }
    case .filesWrite:
      return try write(fromJSON(FileWriteParams.self, params))
    default: throw HelperFailure(.unsupported, "Unknown file operation.")
    }
    return .object(["ok": .bool(true)])
  }

  private func list(_ place: Place, depth: Int, limit: Int, offset: Int) throws -> JSONValue {
    var skip = offset
    var entries: [JSONValue] = []
    var truncated = false
    func visit(_ current: Place, _ left: Int) throws {
      let root = try opened(path(current))
      guard root.folder, let directory = fdopendir(dup(root.handle.fileDescriptor)) else {
        throw closed
      }
      defer { closedir(directory) }
      while let entry = readdir(directory) {
        let length = Int(entry.pointee.d_namlen) + 1
        let name = withUnsafePointer(to: &entry.pointee.d_name) {
          $0.withMemoryRebound(to: CChar.self, capacity: length) { String(cString: $0) }
        }
        if name.hasPrefix(".") { continue }
        let child = Place(
          folderId: place.folderId,
          relPath: current.relPath.isEmpty ? name : current.relPath + "/" + name)
        guard let file = try? opened(path(child)) else { continue }
        if skip > 0 {
          skip -= 1
          if file.folder && left > 1 { try visit(child, left - 1) }
          continue
        }
        if entries.count >= limit {
          truncated = true
          break
        }
        entries.append(
          .object([
            "path": .string(child.relPath), "kind": .string(file.folder ? "folder" : "file"),
            "size": .integer(Int64(file.facts.st_size)),
            "modifiedAt": .integer(Int64(file.modified)), "version": .string(file.version),
          ]))
        if file.folder && left > 1 { try visit(child, left - 1) }
      }
    }
    try visit(place, depth)
    return try jsonValue(FileListResult(entries: entries, truncated: truncated))
  }

  private func write(_ p: FileWriteParams) throws -> JSONValue {
    let dest = try path(p.place, writing: true)
    guard let bytes = Data(base64Encoded: p.data), bytes.count <= 1_048_576 else { throw closed }
    let old = p.expectedSha256.value
    let parent = (dest as NSString).deletingLastPathComponent
    let directory = try opened(parent)
    let leaf = UUID().uuidString
    let temporary = parent + "/" + leaf
    let fd = Darwin.open(temporary, O_CREAT | O_WRONLY | O_NOFOLLOW_ANY | O_EXCL, 0o600)
    guard fd >= 0 else { throw closed }
    let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    var cleanup = true
    defer { if cleanup { _ = unlinkat(directory.handle.fileDescriptor, leaf, 0) } }
    try handle.write(contentsOf: bytes)
    try handle.synchronize()
    if let old {
      let name = (dest as NSString).lastPathComponent
      let locks = ["~$" + name, "~$" + String(name.dropFirst(2)), ".~lock." + name + "#"]
      var info = stat()
      for lock in locks {
        guard fstatat(directory.handle.fileDescriptor, lock, &info, AT_SYMLINK_NOFOLLOW) != 0,
          errno == ENOENT
        else { throw changed }
      }
      let was = try opened(dest)
      guard try digest(data(was)) == old,
        fchmod(handle.fileDescriptor, was.facts.st_mode & 0o777) == 0
      else { throw changed }
    }
    let files = OwnerFiles()
    let publish = FilePublishParams(path: dest, temporary: temporary, replaces: old != nil)
    try files.publish(publish)
    cleanup = false
    if let old {
      if try digest(data(opened(temporary))) != old {
        guard try digest(data(opened(dest))) == digest(bytes) else { throw changed }
        try files.publish(publish)
        cleanup = true
        throw changed
      }
      cleanup = true
    }
    return try jsonValue(FileWriteResult(sha256: digest(bytes), created: old == nil))
  }
}
