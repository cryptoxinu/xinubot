#if os(macOS)
  import Darwin
  import Darwin.membership
  import Foundation

  /// macOS itself, through the tools it ships with. Each is named by its whole path and gets a list of words, never a line for a
  /// shell. An answer that does not have the form it should have is a fault, never "there is none".
  public struct SystemHost: HostSystem {
    private static let admins = "80"
    private static let everyone = "12"
    private let run = Tool()
    private let paths: HostPaths
    public init(_ paths: HostPaths = .standard) { self.paths = paths }

    public func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }

    // MARK: Accounts

    public func accounts() throws -> [HostAccount] {
      let bytes = try run.answer(
        "/usr/bin/dscl", "-plist", ".", "-readall", "/Users", "RecordName", "UniqueID",
        "GeneratedUID", "NFSHomeDirectory")
      let gap = ActFault("the users of this Mac could not be read")
      guard
        let all = try PropertyListSerialization.propertyList(from: bytes, format: nil)
          as? [[String: Any]]
      else { throw gap }
      let word = { (one: [String: Any], key: String) in
        (one["dsAttrTypeStandard:\(key)"] as? [String])?.first
      }
      let found: [HostAccount] = try all.compactMap { one in
        // Records of services have no identity of their own in some cases; they are nobody that signs in.
        guard let name = word(one, "RecordName"),
          let uid = word(one, "UniqueID").flatMap(UInt32.init),
          let uuid = word(one, "GeneratedUID"), UUID(uuidString: uuid) != nil
        else { return nil }
        guard uid >= 500 || uid == 0 else { return nil }
        return HostAccount(
          name: name, uid: uid, uuid: uuid, home: word(one, "NFSHomeDirectory") ?? "",
          isAdmin: try isAdmin(name))
      }
      guard found.contains(where: { $0.uid == 0 }) else { throw gap }
      return found
    }
    private func isAdmin(_ name: String) throws -> Bool {
      let groups = try run.text("/usr/bin/id", "-G", name).split(separator: " ")
      guard !groups.isEmpty else { throw ActFault("the groups of \(name) could not be read") }
      return groups.contains(Substring(Self.admins))
    }
    public func account(uid: UInt32) throws -> HostAccount? {
      var (record, found) = (passwd(), UnsafeMutablePointer<passwd>?.none)
      var words = [CChar](repeating: 0, count: 16_384)
      let answer = getpwuid_r(uid, &record, &words, words.count, &found)
      guard answer == 0 else { throw ActFault("the user \(uid) could not be read") }
      guard found != nil, let name = record.pw_name, let home = record.pw_dir else { return nil }
      var (user, admins) = (UUID().uuid, UUID().uuid)
      var isMember: Int32 = 0
      // The number of the group of administrators is 80 on every Mac.
      guard Self.fill(&user, { mbr_uid_to_uuid(uid, $0) }),
        Self.fill(&admins, { mbr_gid_to_uuid(80, $0) }),
        Self.read(user, { user in Self.read(admins) { mbr_check_membership(user, $0, &isMember) } })
          == 0
      else { throw ActFault("the user \(uid) could not be read") }
      return HostAccount(
        name: String(cString: name), uid: uid, uuid: UUID(uuid: user).uuidString,
        home: String(cString: home), isAdmin: isMember != 0)
    }
    private static func fill(_ id: inout uuid_t, _ ask: (UnsafeMutablePointer<UInt8>) -> Int32)
      -> Bool
    {
      withUnsafeMutableBytes(of: &id) {
        ask($0.baseAddress!.assumingMemoryBound(to: UInt8.self)) == 0
      }
    }
    private static func read(_ id: uuid_t, _ ask: (UnsafePointer<UInt8>) -> Int32) -> Int32 {
      withUnsafeBytes(of: id) { ask($0.baseAddress!.assumingMemoryBound(to: UInt8.self)) }
    }
    public func account(named name: String) throws -> HostAccount? {
      try accounts().first { $0.name == name }
    }

    public func makeAccount(named name: String, fullName: String) throws -> HostAccount {
      let taken = Set(try accounts().map(\.uid))
      var uid = UInt32.random(in: 20_000..<50_000)
      while taken.contains(uid) { uid = UInt32.random(in: 20_000..<50_000) }
      // macOS itself asks for the new password at the terminal, so it is in no list of words and in no file.
      try run.atTerminal(
        "/usr/sbin/sysadminctl", "-addUser", name, "-fullName", fullName, "-UID", String(uid),
        "-GID",
        Self.everyone, "-password", "-")
      guard let made = try account(named: name), made.uid == uid else {
        throw ActFault("macOS did not make the account \(name)")
      }
      do {
        if !FileManager.default.fileExists(atPath: made.home) {
          try run.quiet("/usr/sbin/createhomedir", "-c", "-u", name)
        }
        try plainFolder(made.home)
        try run.quiet("/bin/chmod", "-N", made.home)
        try run.quiet("/bin/chmod", "700", made.home)
        // An empty password would let anybody at the Mac sign in there.
        guard run.status("/usr/bin/dscl", ".", "-authonly", name, "") != 0 else {
          throw ActFault("the new account needs a password. Take a long one")
        }
        try unshare(made)
      } catch {
        try? deleteAccount(made)
        throw error
      }
      return made
    }

    public func deleteAccount(_ account: HostAccount) throws {
      // The same one still, and not another that has taken its name since.
      guard let now = try self.account(named: account.name) else { return }
      guard now.uid == account.uid, now.uuid == account.uuid, !now.isAdmin, now.uid != getuid()
      else {
        throw ActFault("the account \(account.name) is another one by now")
      }
      try unshare(now)
      _ = run.status("/bin/launchctl", "bootout", "user/\(now.uid)")
      try run.quiet("/usr/sbin/sysadminctl", "-deleteUser", now.name)
      guard try self.account(named: account.name) == nil,
        !FileManager.default.fileExists(atPath: now.home)
      else {
        throw ActFault(
          "macOS did not delete the account whole. Give Terminal \"Full Disk Access\" in System Settings, Privacy & Security"
        )
      }
    }

    /// macOS offers the folder Public of each new user to the network as soon as sharing is on.
    private func unshare(_ account: HostAccount) throws {
      let shares = try run.text("/usr/bin/dscl", ".", "-list", "/SharePoints")
      for one in shares.split(separator: "\n") {
        let path = try run.text(
          "/usr/bin/dscl", ".", "-read", "/SharePoints/\(one)", "directory_path")
        if path.hasSuffix(" \(account.home)/Public") {
          try run.quiet("/usr/sbin/sharing", "-r", String(one))
        }
      }
    }

    // MARK: Volumes

    // What `diskutil` calls these in its lists.
    private struct Box: Decodable {
      struct Volume: Decodable {
        var name: String
        var uuid: String
        var used: Int?
        enum CodingKeys: String, CodingKey {
          case name = "Name"
          case uuid = "APFSVolumeUUID"
          case used = "CapacityInUse"
        }
      }
      var volumes: [Volume]
      enum CodingKeys: String, CodingKey { case volumes = "Volumes" }
    }
    private struct Boxes: Decodable {
      var containers: [Box]
      enum CodingKeys: String, CodingKey { case containers = "Containers" }
    }
    private struct Disk: Decodable {
      var device: String?
      var container: String?
      enum CodingKeys: String, CodingKey {
        case device = "DeviceNode"
        case container = "APFSContainerReference"
      }
    }

    private func boxes() throws -> [Box] {
      let bytes = try run.answer("/usr/sbin/diskutil", "apfs", "list", "-plist")
      guard let all = try? PropertyListDecoder().decode(Boxes.self, from: bytes),
        !all.containers.isEmpty
      else { throw ActFault("the volumes of this Mac could not be read whole") }
      return all.containers
    }
    private func disk(_ which: String) throws -> Disk {
      let bytes = try run.answer("/usr/sbin/diskutil", "info", "-plist", which)
      return try PropertyListDecoder().decode(Disk.self, from: bytes)
    }
    /// Device and place of all that is open.
    private func mounts() throws -> [String: String] {
      var list: UnsafeMutablePointer<statfs>?
      let count = getmntinfo_r_np(&list, MNT_NOWAIT)
      guard count > 0, let list else { throw ActFault("it is not known what is open on this Mac") }
      defer { free(list) }
      var all: [String: String] = [:]
      for n in 0..<Int(count) {
        let device = Self.word(&list[n].f_mntfromname)
        let place = Self.word(&list[n].f_mntonname)
        let data = "/System/Volumes/Data/"
        all[device] = place.hasPrefix(data) ? "/" + place.dropFirst(data.count) : place
      }
      return all
    }
    private static func word<T>(_ raw: inout T) -> String {
      withUnsafeBytes(of: &raw) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    }

    public func volumes() throws -> [HostVolume] {
      let open = try mounts()
      return try boxes().flatMap(\.volumes).map { one in
        // Asked only for ours, as each question takes a moment.
        let isOurs = one.name.hasPrefix("Xinu")
        let device = isOurs ? try disk(one.uuid).device : nil
        if isOurs && device == nil {
          throw ActFault("the volume \(one.uuid) could not be read")
        }
        return HostVolume(
          name: one.name, uuid: one.uuid,
          usedGB: Int((Double(one.used ?? 0) / 1_000_000_000).rounded(.up)),
          openAt: device.flatMap { open[$0] })
      }
    }

    public func isOpen(_ volumeUUID: String, at place: String) -> Bool {
      var facts = statfs()
      guard statfs(place, &facts) == 0 else { return false }
      let at = Self.word(&facts.f_mntonname)
      guard at == place || at == "/System/Volumes/Data\(place)" else { return false }
      let seen = try? URL(filePath: place).resourceValues(forKeys: [.volumeUUIDStringKey])
      return seen?.volumeUUIDString?.uppercased() == volumeUUID.uppercased()
    }

    public func makeKey(at path: String) throws {
      var random = SystemRandomNumberGenerator()
      let secret = (0..<32).map { _ in UInt8.random(in: 0...255, using: &random) }
      let hex = secret.map { String(format: "%02x", $0) }.joined()
      try RootFile.write(Data(hex.utf8), to: path, mode: 0o400)
      try run.quiet("/usr/bin/tmutil", "addexclusion", path)
    }

    public func makeVolume(named name: String, limitGB: Int, keyFile: String) throws -> HostVolume {
      guard let box = try disk("/System/Volumes/Data").container else {
        throw ActFault("the disk of this Mac could not be read")
      }
      // No room is kept free for it (R-246): the start disk's floor is held by the warden.
      try run.quiet(
        "/usr/sbin/diskutil", "apfs", "addVolume", box, "APFS", name, "-stdinpassphrase", "-quota",
        "\(limitGB)g", "-nomount", input: keyFile)
      let made = try volumes().filter { $0.name == name }
      guard made.count == 1, let one = made.first else { throw ActFault("the volume was not made") }
      guard
        run.status(
          "/usr/sbin/diskutil", "apfs", "unlockVolume", one.uuid, "-user", "disk",
          "-stdinpassphrase",
          "-verify", input: keyFile) == 0
      else { throw ActFault("the new volume does not open with its key") }
      return one
    }

    public func openVolume(
      _ volume: HostVolume, at place: String, for account: HostAccount, job: String
    )
      throws
    {
      try startJob("\(paths.jobs)/\(job).plist", label: job)
      var isOpen = false
      for _ in 0..<60 where !isOpen {
        isOpen = try volumes().first { $0.uuid == volume.uuid }?.openAt == place
        if !isOpen { sleep(1) }
      }
      guard isOpen else { throw ActFault("the volume did not open at \(place)") }
      try run.quiet("/usr/sbin/diskutil", "enableOwnership", volume.uuid)
      try run.quiet("/usr/bin/tmutil", "addexclusion", "-v", place)
      try RootFile.write(Data(), to: "\(place)/.metadata_never_index", mode: 0o444)
      try run.quiet("/usr/sbin/chown", "\(account.uid):\(Self.everyone)", place)
      try run.quiet("/bin/chmod", "700", place)
    }

    public func deleteVolume(_ volume: HostVolume) throws {
      guard let now = try volumes().first(where: { $0.uuid == volume.uuid }) else { return }
      guard now.name == volume.name, HostedRecord.isVolumeName(now.name) else {
        throw ActFault("the volume \(volume.uuid) is not one that this command made")
      }
      if let place = now.openAt {
        _ = run.status("/usr/bin/tmutil", "removeexclusion", "-v", place)
        try run.quiet("/usr/sbin/diskutil", "unmount", "force", now.uuid)
      }
      try run.quiet("/usr/sbin/diskutil", "apfs", "deleteVolume", now.uuid)
      guard try !volumes().contains(where: { $0.uuid == now.uuid }) else {
        throw ActFault("the volume \(now.uuid) is still there")
      }
    }

    // MARK: Jobs, sessions, processes

    public func startJob(_ path: String, label: String) throws {
      try endJob(label)
      try run.quiet("/bin/launchctl", "bootstrap", "system", path)
    }
    public func endJob(_ label: String) throws {
      guard run.status("/bin/launchctl", "print", "system/\(label)") == 0 else { return }
      try run.quiet("/bin/launchctl", "bootout", "system/\(label)")
      for _ in 0..<20 where run.status("/bin/launchctl", "print", "system/\(label)") == 0 {
        usleep(250_000)
      }
    }

    /// Whoever is signed in has a login window that runs in their name, also behind a locked screen.
    public func isSignedIn(_ uid: UInt32) throws -> Bool {
      try processes(of: uid, releases: "/nowhere", data: "/nowhere").contains(where: \.isSession)
    }

    /// The name of its job comes from root's own copy, which the account cannot change.
    private func appJob(_ account: HostAccount) throws -> String? {
      let ready = "\(paths.volumes)/\(account.name)/start.plist"
      guard let bytes = FileManager.default.contents(atPath: ready) else { return nil }
      let words = try PropertyListSerialization.propertyList(from: bytes, format: nil)
      return (words as? [String: Any])?["Label"] as? String
    }
    public func endSessionJob(_ account: HostAccount) throws {
      guard let label = try appJob(account) else { return }
      let job = "gui/\(account.uid)/\(label)"
      guard run.status("/bin/launchctl", "print", job) == 0 else { return }
      // It answers before the app has ended, and with an error where the end takes long.
      _ = run.status("/bin/launchctl", "bootout", job)
      for _ in 0..<60 {
        if run.status("/bin/launchctl", "print", job) != 0 { return }
        usleep(500_000)
      }
      throw ActFault("the app of \(account.name) does not end")
    }
    public func startSession(_ account: HostAccount, job: String) throws {
      guard let label = try appJob(account) else {
        throw ActFault("the job that starts it is gone")
      }
      let session = "gui/\(account.uid)"
      if run.status("/bin/launchctl", "print", "\(session)/\(label)") != 0 {
        try run.quiet("/bin/launchctl", "bootstrap", session, job)
      }
      try run.quiet("/bin/launchctl", "kickstart", "\(session)/\(label)")
    }

    public func processes(of uid: UInt32, releases: String, data: String) throws -> [HostProcess] {
      guard uid != 0 else { throw ActFault("the processes of root are nobody's installation") }
      // One more than asked, as new ones may begin in between.
      let size = proc_listpids(UInt32(PROC_UID_ONLY), uid, nil, 0)
      guard size >= 0 else { throw ActFault("it is not known which programs run") }
      var pids = [pid_t](repeating: 0, count: Int(size) / MemoryLayout<pid_t>.size + 64)
      let got = proc_listpids(
        UInt32(PROC_UID_ONLY), uid, &pids, Int32(pids.count * MemoryLayout<pid_t>.size))
      guard got >= 0 else { throw ActFault("it is not known which programs run") }
      let real = pids.prefix(Int(got) / MemoryLayout<pid_t>.size).filter { $0 > 1 }
      return real.compactMap { pid in
        guard Self.owner(pid) == uid, let used = Self.used(pid) else { return nil }
        let program = Self.program(pid)
        let isOfInstallation = program.hasPrefix("\(releases)/") || program.hasPrefix("\(data)/")
        return HostProcess(
          pid: pid, memoryMB: used.memoryMB, cpuMs: used.cpuMs, isOfInstallation: isOfInstallation,
          isHelper: isOfInstallation && program.hasSuffix("/Contents/MacOS/Xinu Host"),
          isSession: program
            == "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow")
      }
    }
    private static func owner(_ pid: pid_t) -> uid_t? {
      var info = proc_bsdshortinfo()
      let size = Int32(MemoryLayout<proc_bsdshortinfo>.size)
      guard proc_pidinfo(pid, PROC_PIDT_SHORTBSDINFO, 0, &info, size) == size else { return nil }
      return info.pbsi_uid
    }
    private static func program(_ pid: pid_t) -> String {
      var bytes = [UInt8](repeating: 0, count: 4 * Int(MAXPATHLEN))
      let count = proc_pidpath(pid, &bytes, UInt32(bytes.count))
      return count > 0 ? String(decoding: bytes.prefix(Int(count)), as: UTF8.self) : ""
    }
    private static let ticks: Double = {
      var base = mach_timebase_info_data_t()
      mach_timebase_info(&base)
      return Double(base.numer) / Double(max(base.denom, 1)) / 1_000_000
    }()
    private static func used(_ pid: pid_t) -> (memoryMB: Int, cpuMs: Int)? {
      var info = rusage_info_v4()
      let answer = withUnsafeMutablePointer(to: &info) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
          proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
        }
      }
      guard answer == 0 else { return nil }
      return (
        Int(info.ri_phys_footprint / 1_000_000),
        Int(Double(info.ri_user_time + info.ri_system_time) * ticks)
      )
    }
    public func end(_ pids: [Int32], of uid: UInt32, force: Bool) {
      guard uid != 0 else { return }
      for pid in pids where pid > 1 && Self.owner(pid) == uid {
        kill(pid, force ? SIGKILL : SIGTERM)
      }
    }

    // MARK: Room

    public func room() throws -> HostRoom {
      var pages = vm_statistics64()
      var count = mach_msg_type_number_t(
        MemoryLayout<vm_statistics64>.size / MemoryLayout<integer_t>.size)
      let port = mach_host_self()
      defer { mach_port_deallocate(mach_task_self_, port) }
      let answer = withUnsafeMutablePointer(to: &pages) {
        $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
          host_statistics64(port, HOST_VM_INFO64, $0, &count)
        }
      }
      var disk = statfs()
      guard answer == KERN_SUCCESS, statfs("/System/Volumes/Data", &disk) == 0 else {
        throw ActFault("the memory or the disk of this Mac could not be read")
      }
      let page = Int(sysconf(_SC_PAGESIZE))
      // Free memory with the file cache: what a program that asks for it gets without a write to the swap.
      let free = (Int(pages.free_count) + Int(pages.external_page_count)) * page
      return HostRoom(
        freeMB: free / 1_000_000, swappedOutMB: Int(pages.swapouts) * page / 1_000_000,
        freeDiskGB: Int(disk.f_bavail) * Int(disk.f_bsize) / 1_000_000_000)
    }

    public func homeMB(_ account: HostAccount) throws -> Int {
      let kilobytes = try run.text("/usr/bin/du", "-skx", account.home, allowing: [0, 1])
        .split(whereSeparator: { $0 == "\t" || $0 == " " }).first.flatMap { Int($0) }
      guard let kilobytes else { throw ActFault("the home of \(account.name) could not be read") }
      return kilobytes / 1000
    }

    // MARK: Builds

    /// The app of a build, or the disk image of a release. The digest of an image is the one that its release states and that
    /// the person signed for; one of an app fits no release, so it goes only where there is no owner yet.
    public func check(build: String) throws -> InstallationStatus.Ready {
      let own = try Signature.ofThisProgram()
      if build.hasSuffix(".dmg") {
        guard build.hasPrefix("/"),
          run.status("/usr/bin/codesign", "--verify", "--strict", "-R=\(own.anchor)", build) == 0
        else { throw Self.foreign(build) }
        let digest = try run.text("/usr/bin/shasum", "-a", "256", build).prefix(64)
        guard SeenStatus.hash(String(digest)) != nil else { throw Self.foreign(build) }
        return try inside(build) {
          .init(version: try version(of: $0, own), digest: String(digest))
        }
      }
      return .init(version: try version(of: build, own), digest: try Signature.digest(of: build))
    }
    public func confirmPlacement(
      app: String, account: HostAccount, build: InstallationStatus.Ready, commit: String,
      checked: Int
    ) throws {
      guard try isRootsAlone(app: app), account.uid != 0 else { throw Self.foreign(app) }
      let current = try version(of: app, Signature.ofThisProgram())
      let info = try Data(contentsOf: URL(filePath: "\(app)/Contents/Info.plist"))
      guard
        let words = try PropertyListSerialization.propertyList(from: info, format: nil)
          as? [String: Any],
        let repository = words["XinuRepository"] as? String
      else { throw Self.foreign(app) }
      let daemon = "\(app)/Contents/Resources/daemon"
      let approval =
        "\(repository):\(current):\(build.version):\(commit):\(build.digest):\(checked)"
      switch run.status(
        "/usr/bin/sudo", "-n", "-H", "-u", "#\(account.uid)", "\(daemon)/xinud",
        "\(daemon)/xinud.mjs", "--placement", approval)
      {
      case 0: return
      case 2: throw ActFault("This version was withdrawn. The earlier version is still in place.")
      case 3:
        throw ActFault("The proof did not match this build. The earlier version is still in place.")
      case 4:
        throw ActFault("Open this account's data volume and check its backup before trying again.")
      default:
        throw ActFault(
          "Placement is waiting for a current proof. The approval still stands. Check private updates and try again."
        )
      }
    }

    private static func foreign(_ build: String) -> ActFault {
      ActFault("\(build) is no build of Xinu Host that is signed as this one is")
    }
    private func version(of app: String, _ own: Signature) throws -> String {
      let list = "\(app)/Contents/Info.plist"
      guard app.hasPrefix("/"), app.hasSuffix("/\(Command.appName)"),
        run.status("/usr/bin/codesign", "--verify", "--strict", "--deep", app) == 0,
        run.status("/usr/bin/codesign", "--verify", "-R=\(own.host)", app) == 0,
        run.status("/usr/bin/codesign", "--verify", "--check-notarization", "-R=notarized", app)
          == 0,
        let bytes = FileManager.default.contents(atPath: list),
        let words = try PropertyListSerialization.propertyList(from: bytes, format: nil)
          as? [String: Any],
        let version = (words["CFBundleShortVersionString"] as? String).flatMap(SeenStatus.version)
      else { throw Self.foreign(app) }
      return version
    }
    /// Opens the image for reading, out of sight, for as long as the work takes.
    private func inside<T>(_ image: String, _ work: (String) throws -> T) throws -> T {
      let place = "\(paths.root)/.image"
      _ = run.status("/usr/bin/hdiutil", "detach", "-force", place)
      try FileManager.default.createDirectory(
        atPath: place, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      try run.quiet(
        "/usr/bin/hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", place,
        image)
      defer {
        _ = run.status("/usr/bin/hdiutil", "detach", "-force", place)
        rmdir(place)
      }
      return try work("\(place)/\(Command.appName)")
    }

    public func copy(build: String, to place: String) throws {
      let copy = { (app: String) in
        try run.quiet("/usr/bin/ditto", "--noqtn", app, place)
        try run.quiet("/usr/sbin/chown", "-RP", "root:wheel", place)
        try run.quiet("/bin/chmod", "-R", "go-w", place)
      }
      if build.hasSuffix(".dmg") { try inside(build, copy) } else { try copy(build) }
    }

    public func isRootsAlone(app: String) throws -> Bool {
      let gap = ActFault("who can change \(app) could not be read")
      func facts(_ path: String) throws -> stat {
        var one = stat()
        guard lstat(path, &one) == 0 else { throw gap }
        return one
      }
      // The folders above it: an administrator may put apps into the folder of apps, and may use sudo as well.
      var above = (app as NSString).deletingLastPathComponent
      while true {
        let one = try facts(above)
        let isClosed =
          one.st_mode & S_IWOTH == 0
          && (one.st_mode & S_IWGRP == 0 || one.st_gid == 0 || one.st_gid == 80)
        guard one.st_uid == 0, one.st_mode & S_IFMT == S_IFDIR, isClosed else { return false }
        if above == "/" { break }
        above = (above as NSString).deletingLastPathComponent
      }
      guard try facts(app).st_mode & S_IFMT == S_IFDIR else { return false }
      let inside = try FileManager.default.subpathsOfDirectory(atPath: app)
      for path in [app] + inside.map({ "\(app)/\($0)" }) {
        let one = try facts(path)
        let isLink = one.st_mode & S_IFMT == S_IFLNK
        guard one.st_uid == 0, isLink || one.st_mode & (S_IWGRP | S_IWOTH) == 0 else {
          return false
        }
        // A list beside the mode can let others write all the same.
        if let list = acl_get_link_np(path, ACL_TYPE_EXTENDED) {
          acl_free(UnsafeMutableRawPointer(list))
          return false
        }
      }
      return true
    }

    // MARK: What the account may read and write

    public func letRead(_ account: String, _ path: String) throws {
      try run.quiet("/bin/chmod", "+a", "user:\(account) allow read", path)
    }
    public func give(_ account: HostAccount, folder path: String) throws {
      try plainFolder(path)
      try run.quiet("/usr/sbin/chown", "\(account.uid):\(Self.everyone)", path)
      try run.quiet("/bin/chmod", "700", path)
    }
    private func plainFolder(_ path: String) throws {
      var facts = stat()
      guard lstat(path, &facts) == 0, facts.st_mode & S_IFMT == S_IFDIR else {
        throw ActFault("\(path) is not a folder")
      }
    }

    /// The same job that the app has at every other place (`agent.plist`), only with the whole path of this copy. It lies in the
    /// home of the account, so that macOS loads it for nobody else, and the account itself puts it there: root never writes
    /// by a path that somebody else can change.
    public func startAtSignIn(_ account: HostAccount, app: String) throws {
      let form = "\(app)/Contents/Library/LaunchAgents/agent.plist"
      guard let bytes = FileManager.default.contents(atPath: form),
        var job = try PropertyListSerialization.propertyList(from: bytes, format: nil)
          as? [String: Any], job["Label"] is String,
        let program = job.removeValue(forKey: "BundleProgram") as? String
      else { throw ActFault("this build of Xinu Host has no job for its start") }
      job["ProgramArguments"] = ["\(app)/\(program)"]
      let plist = try PropertyListSerialization.data(
        fromPropertyList: job, format: .xml, options: 0)
      let ready = "\(paths.volumes)/\(account.name)/start.plist"
      try RootFile.write(plist, to: ready, mode: 0o644)
      try run.quiet(
        "/usr/bin/sudo", "-n", "-H", "-u", account.name, "/bin/sh", "-c",
        "umask 077; /bin/mkdir -p \"${1%/*}\" && /bin/cp \"$2\" \"$1\" && /bin/chmod 600 \"$1\"",
        "sh",
        Command.signInJob(account), ready)
    }

    public func forgetTraces(of account: HostAccount) throws {
      let files = FileManager.default
      for one in [
        "/private/var/at/tabs/\(account.name)", "/private/var/mail/\(account.name)",
      ] where files.fileExists(atPath: one) {
        try files.removeItem(atPath: one)
      }
      // The number may belong to somebody else by now. Then what carries it stays.
      guard try !accounts().contains(where: { $0.uid == account.uid }) else { return }
      _ = run.status(
        "/usr/bin/find", "/private/var/folders", "-mindepth", "2", "-maxdepth", "2", "-type", "d",
        "-user", String(account.uid), "-exec", "/bin/rm", "-rfx", "{}", "+")
      _ = run.status(
        "/usr/bin/find", "/private/var/at/jobs", "-type", "f", "-user", String(account.uid),
        "-delete")
    }
  }

  /// One tool of macOS after the other. It inherits no word of the environment.
  struct Tool {
    private static let clean = [
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C", "HOME": "/var/root",
    ]
    private func process(_ words: [String], input: String?) throws -> Process {
      let process = Process()
      process.executableURL = URL(filePath: words[0])
      process.arguments = Array(words.dropFirst())
      process.environment = Self.clean
      process.currentDirectoryURL = URL(filePath: "/")
      process.standardInput =
        try input.map { try FileHandle(forReadingFrom: URL(filePath: $0)) } ?? .nullDevice
      return process
    }
    private func go(_ words: [String], input: String?) throws -> (status: Int32, said: Data) {
      let process = try process(words, input: input)
      let pipe = Pipe()
      process.standardOutput = pipe
      process.standardError = FileHandle.nullDevice
      try process.run()
      let said = try pipe.fileHandleForReading.readToEnd() ?? Data()
      process.waitUntilExit()
      return (process.terminationReason == .exit ? process.terminationStatus : -1, said)
    }
    func status(_ words: String..., input: String? = nil) -> Int32 {
      (try? go(words, input: input).status) ?? -1
    }
    func quiet(_ words: String..., input: String? = nil) throws {
      let status = try go(words, input: input).status
      guard status == 0 else {
        throw ActFault(
          "\(words[0].split(separator: "/").last ?? "") \(words.dropFirst().first ?? "") did not work (\(status))"
        )
      }
    }
    func answer(_ words: String...) throws -> Data { try data(words, [0]) }
    func text(_ words: String..., allowing: Set<Int32> = [0]) throws -> String {
      String(decoding: try data(words, allowing), as: UTF8.self)
        .trimmingCharacters(in: .whitespacesAndNewlines)
    }
    private func data(_ words: [String], _ allowed: Set<Int32>) throws -> Data {
      let (status, said) = try go(words, input: nil)
      guard allowed.contains(status) else {
        throw ActFault("\(words[0].split(separator: "/").last ?? "") gave no answer (\(status))")
      }
      return said
    }
    /// For a question that macOS itself asks the operator.
    func atTerminal(_ words: String...) throws {
      let process = try process(words, input: nil)
      process.standardInput = FileHandle.standardInput
      try process.run()
      process.waitUntilExit()
      guard process.terminationStatus == 0 else { throw ActFault("macOS did not take that") }
    }
  }
#endif
