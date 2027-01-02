import Darwin
import Foundation
import Synchronization
import XinuProtocol

/// What only macOS can say of a file of the owner, and the one step with it that no other program part can make.
/// The daemon checks which paths a bot may touch; nothing here reads, returns or logs what a file holds.
public struct OwnerFiles: Sendable {
  public struct Cloud: Sendable {
    public var isCopied: Bool
    public var isShared: Bool
    public init(isCopied: Bool, isShared: Bool) {
      self.isCopied = isCopied
      self.isShared = isShared
    }
  }

  let cloud: @Sendable (String) throws -> Cloud
  let accounts: @Sendable () -> [uid_t]

  public init(
    cloud: @escaping @Sendable (String) throws -> Cloud = Self.askSystem,
    accounts: @escaping @Sendable () -> [uid_t] = Self.everyAccount
  ) {
    self.cloud = cloud
    self.accounts = accounts
  }

  /// The system can be slow here, or hang on a volume that is gone, so it gets a thread of its own.
  func answer<T: Sendable>(_ work: @escaping @Sendable (OwnerFiles) throws -> T) async throws -> T {
    try await withCheckedThrowingContinuation { done in
      DispatchQueue.global().async { done.resume(with: Result { try work(self) }) }
    }
  }

  // MARK: Who else can read it

  /// Throws where the system did not say it. Then nobody may take the place for the owner's alone.
  func place(_ path: String) throws -> FilePlace {
    let steps = try way(to: path)
    var (isCopied, isShared) = (false, false)
    for step in steps {
      let found = try cloud(step)
      isCopied = isCopied || found.isCopied
      isShared = isShared || found.isShared
    }
    return FilePlace(
      copiedBy: isCopied ? "iCloud" : nil, shared: isShared,
      othersRead: try accounts().contains(where: Self.isSomebodyElse) && othersRead(steps))
  }

  /// The path, or the nearest folder that is there, and every folder above it, the innermost first.
  private func way(to path: String) throws -> [String] {
    var at = try Self.absolute(path)
    var facts = stat()
    while lstat(at, &facts) != 0 {
      guard errno == ENOENT || errno == ENOTDIR else { throw said("this place cannot be read") }
      at = parent(at)
    }
    var steps = [at]
    while at != "/" {
      at = parent(at)
      steps.append(at)
    }
    return steps
  }

  public static let askSystem: @Sendable (String) throws -> Cloud = { path in
    let values = try URL(filePath: path).resourceValues(
      forKeys: [.isUbiquitousItemKey, .ubiquitousItemIsSharedKey])
    return Cloud(
      isCopied: values.isUbiquitousItem ?? false, isShared: values.ubiquitousItemIsShared ?? false)
  }

  /// Whether another account comes through every folder and may read the last thing. In doubt it may.
  private func othersRead(_ steps: [String]) throws -> Bool {
    var isOpen = true
    for (n, step) in steps.enumerated() {
      var (facts, volume) = (stat(), statfs())
      guard lstat(step, &facts) == 0, statfs(step, &volume) == 0 else {
        throw said("this place cannot be read")
      }
      if letsOthersIn(step) { return true }
      // On such a volume every account counts as the owner of everything.
      if volume.f_flags & UInt32(MNT_IGNORE_OWNERSHIP) != 0 { continue }
      // People of this Mac are in the group `staff`; only the system is in the group 0.
      let groupCounts = facts.st_gid != 0
      let isFolder = facts.st_mode & S_IFMT == S_IFDIR
      let needed: [mode_t] = n == 0 ? (isFolder ? [4, 1] : [4]) : [1]
      let may = needed.allSatisfy { bit in
        facts.st_mode & bit != 0 || (groupCounts && facts.st_mode & (bit << 3) != 0)
      }
      isOpen = isOpen && may
    }
    return isOpen
  }

  /// Whether an entry of the access list lets somebody read, whoever it is: the owner needs none.
  private func letsOthersIn(_ path: String) -> Bool {
    guard let list = acl_get_link_np(path, ACL_TYPE_EXTENDED) else { return false }
    defer { acl_free(UnsafeMutableRawPointer(list)) }
    var entry: acl_entry_t?
    var next = ACL_FIRST_ENTRY.rawValue
    while acl_get_entry(list, next, &entry) == 0, let one = entry {
      next = ACL_NEXT_ENTRY.rawValue
      var (tag, rights) = (ACL_UNDEFINED_TAG, acl_permset_t(bitPattern: 0))
      guard acl_get_tag_type(one, &tag) == 0, acl_get_permset(one, &rights) == 0 else {
        return true
      }
      if tag == ACL_EXTENDED_ALLOW, let rights, acl_get_perm_np(rights, ACL_READ_DATA) != 0 {
        return true
      }
    }
    return false
  }

  /// People begin at 501. An account for sharing alone counts, too: nobody can log in to it, and it reads over the network.
  private static func isSomebodyElse(_ account: uid_t) -> Bool {
    account > 500 && account < 0x7fff_ffff && account != getuid()
  }

  /// The list of accounts is one for the whole process.
  private static let reading = Mutex(())
  public static let everyAccount: @Sendable () -> [uid_t] = {
    reading.withLock { _ in
      setpwent()
      defer { endpwent() }
      var all: [uid_t] = []
      while let row = getpwent()?.pointee { all.append(row.pw_uid) }
      return all
    }
  }

  // MARK: The exchange

  /// Puts `temporary` in the place of `path`. With `replaces` the two change places, so what stood there at that very
  /// moment is in `temporary` afterwards, and nothing is lost. Tags and access rules go over first.
  func publish(_ p: FilePublishParams) throws {
    let (path, temporary) = (try Self.absolute(p.path), try Self.absolute(p.temporary))
    guard path != temporary, parent(path) == parent(temporary) else {
      throw HelperFailure(.invalidArgument, "the two files are not in one folder")
    }
    try needFile(temporary)
    if p.replaces {
      try needFile(path)
      let what = copyfile_flags_t(COPYFILE_ACL | COPYFILE_XATTR | COPYFILE_NOFOLLOW)
      guard copyfile(path, temporary, nil, what) == 0 else {
        throw said("the tags and access rules of the file cannot be carried over")
      }
    }
    let how = UInt32(p.replaces ? RENAME_SWAP : RENAME_EXCL) | UInt32(RENAME_NOFOLLOW_ANY)
    guard renamex_np(temporary, path, how) == 0 else {
      let why = errno
      // A rule against deleting would keep the file beside it there, where nobody sees it.
      if p.replaces { dropRules(temporary) }
      errno = why
      switch why {
      case EEXIST: throw HelperFailure(.conflict, "something has this name already")
      case ENOTSUP, EINVAL:
        throw HelperFailure(.unsupported, "this volume cannot exchange two files in one step")
      case ENOENT: throw HelperFailure(.notFound, "one of the files is gone")
      default: throw said("the file cannot be put in its place")
      }
    }
  }

  private func dropRules(_ path: String) {
    guard let none = acl_init(1) else { return }
    defer { acl_free(UnsafeMutableRawPointer(none)) }
    _ = acl_set_link_np(path, ACL_TYPE_EXTENDED, none)
  }

  private func needFile(_ path: String) throws {
    var facts = stat()
    guard lstat(path, &facts) == 0 else {
      throw errno == ENOENT
        ? HelperFailure(.notFound, "one of the files is gone") : said("the file cannot be read")
    }
    guard facts.st_mode & S_IFMT == S_IFREG else {
      throw HelperFailure(.invalidArgument, "this is no plain file")
    }
  }

  static func absolute(_ path: String) throws -> String {
    let parts = path.split(separator: "/", omittingEmptySubsequences: false).dropFirst()
    guard path.hasPrefix("/"),
      path == "/" || !parts.contains(where: { ["", ".", ".."].contains($0) }),
      !path.utf8.contains(0)
    else { throw HelperFailure(.invalidArgument, "this is no whole path") }
    return path
  }

  private func parent(_ path: String) -> String {
    let end = path.lastIndex(of: "/")!
    return end == path.startIndex ? "/" : String(path[..<end])
  }

  /// Which path it was, the daemon knows. A message never names one.
  private func said(_ what: String) -> HelperFailure {
    let code: ErrorCode = [ENOSPC, EDQUOT].contains(errno) ? .diskLow : .toolFailed
    return HelperFailure(
      [EACCES, EPERM].contains(errno) ? .permissionMissing : code, "\(what) (\(errno))")
  }
}
