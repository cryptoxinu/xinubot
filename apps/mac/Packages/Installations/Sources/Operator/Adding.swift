import Foundation

/// What `add` is in the middle of. It is written before the first step, with each identity as soon as there is one, and goes
/// after the last step or after the last thing was taken away. So a power cut leaves nothing that nobody knows of.
struct Begun: Codable, Equatable {
  var generation: Int
  var name: String
  var accountUUID: String?
  var volumeUUID: String?

  static func read(_ paths: HostPaths) throws -> Begun? {
    guard FileManager.default.fileExists(atPath: paths.adding) else { return nil }
    guard let bytes = FileManager.default.contents(atPath: paths.adding),
      let begun = try? JSONDecoder().decode(Begun.self, from: bytes), begun.generation >= 1
    else {
      throw ActFault("the note of an `add` that was begun cannot be read. Nothing was changed")
    }
    return begun
  }
  func write(_ paths: HostPaths) throws {
    try RootFile.write(json(self), to: paths.adding, mode: 0o600)
  }
}

/// One act that makes the whole of it, and takes each thing away again when a later step fails (R-249, point 1).
extension Command {
  func add(_ name: String) throws {
    let entries = try registry.entries()
    if entries.contains(where: { if case .damaged = $0 { true } else { false } }) {
      throw ActFault("a record in the registry is damaged. Nothing was changed")
    }
    if try endBegun() { return }
    if try beginWarden() {
      throw ActFault("this Mac is measured from now on. Come back after a day of its usual work")
    }
    let hosted = entries.filter { if case .hosted = $0 { true } else { false } }
    guard hosted.count < Figures.hosted else {
      throw ActFault("This computer has room for one hosted bot.")
    }
    try admit(peakMB: Figures.peakMB, diskGB: Figures.diskGB)
    let build = try system.check(build: ownApp)
    let generation = try registry.nextGeneration()
    let accountName = HostedRecord.accountName(generation)
    let volumeName = HostedRecord.volumeName(generation)
    // Whatever has such a name already was not made for this one.
    guard try system.account(named: accountName) == nil,
      try !system.volumes().contains(where: { $0.name == volumeName }),
      !FileManager.default.fileExists(atPath: paths.home(ofVolume: accountName))
    else {
      throw ActFault(
        "there is an account, a volume or a folder with the name of number \(generation) already. Nothing was changed"
      )
    }

    try logged(.add, generation, shows: false) {
      var begun = Begun(generation: generation, name: name)
      try begun.write(paths)
      do {
        try make(&begun, build)
      } catch {
        let why = Self.words(error)
        do { try takeAway(begun) } catch {
          throw ActFault(
            "\(why). What had been made could not be taken away whole: \(Self.words(error)). Run `add` again, and it goes on with that"
          )
        }
        throw ActFault("\(why). What had been made was taken away again")
      }
      try FileManager.default.removeItem(atPath: paths.adding)
    }
    talk.say("number \(generation) is made. What only you can do now:")
    sayNext(generation)
  }

  /// What the system said may hold a path, so only words of this command are passed on.
  private static func words(_ error: any Error) -> String {
    (error as? ActFault)?.description ?? "macOS did not answer"
  }

  private func sayNext(_ generation: Int) {
    talk.say(
      "  1. Sign in to \(HostedRecord.accountName(generation)) at this Mac once, not to iCloud, and choose a folder for its backups in Xinu Host there"
    )
    talk.say(
      "  2. Lock the screen and do not sign out. After each restart of this Mac, sign in there again"
    )
    talk.say(
      "  3. `xinu-install invite \(generation)` gives the invitation for the person. Send it to them"
    )
    talk.say("  4. When they join, read them the code that Xinu Host shows in that account")
  }

  /// An `add` that was broken off, by a power cut or by a step that could not be taken back. With its record it lacks only the
  /// start at sign-in, and gets it: then true. Without one nobody can have used it, and it is taken away.
  private func endBegun() throws -> Bool {
    guard let begun = try Begun.read(paths) else { return false }
    let n = begun.generation
    if case .hosted(let record)? = registry.entry(n) {
      let account = try theirs(record)
      try logged(.add, n, shows: false) {
        try system.startAtSignIn(account, app: "\(current(n))/\(Self.appName)")
        try FileManager.default.removeItem(atPath: paths.adding)
      }
      talk.say("number \(n) had been begun, and is finished now. What only you can do now:")
      sayNext(n)
      return true
    }
    let account = try system.account(named: HostedRecord.accountName(n))
    let volume = try system.volumes().first { $0.name == HostedRecord.volumeName(n) }
    if account != nil || volume != nil {
      talk.say(
        "Number \(n) was begun and broken off, before anybody could use it. It left on this Mac:")
      if let account {
        talk.say("  the account \(account.name) with its home folder \(account.home)")
      }
      if let volume { talk.say("  the volume \(volume.name), \(volume.uuid.prefix(8))") }
      guard talk.ask("Type yes to take that away for good")?.lowercased() == "yes" else {
        throw ActFault("Nothing was changed")
      }
    }
    try takeAway(begun)
    return false
  }

  /// All that `add` can have made for this number, found by the names that only it gives. It can be done again and again.
  private func takeAway(_ begun: Begun) throws {
    let n = begun.generation
    let name = HostedRecord.accountName(n)
    let files = FileManager.default
    let account = try system.account(named: name)
    let volumes = try system.volumes().filter { $0.name == HostedRecord.volumeName(n) }
    if let account {
      guard !account.isAdmin, account.uid != operatorUid,
        begun.accountUUID.map({ same($0, account.uuid) }) != false
      else {
        throw ActFault(
          "the account \(name) is not as it was made, so it was left alone. Delete it by hand")
      }
    }
    guard volumes.count <= 1,
      volumes.allSatisfy({ one in begun.volumeUUID.map { same($0, one.uuid) } != false })
    else {
      throw ActFault("there is another volume with the name of number \(n), so none was deleted")
    }

    // The number is spent, and nothing may start from its record while it goes.
    try registry.retire(n, at: system.now())
    if files.fileExists(atPath: paths.openerJob(name)) {
      try system.endJob(HostPaths.openerLabel(name))
      try files.removeItem(atPath: paths.openerJob(name))
    }
    if let volume = volumes.first {
      try system.deleteVolume(volume)
      guard try !system.volumes().contains(where: { same($0.uuid, volume.uuid) }) else {
        throw ActFault("the volume \(volume.name) is still there, so its key stays")
      }
    }
    if let account { try system.deleteAccount(account) }
    for path in [
      paths.home(ofVolume: name), paths.releases(n), paths.statusFolder(n), paths.drop(n),
      paths.adding,
    ] where files.fileExists(atPath: path) {
      try files.removeItem(atPath: path)
    }
  }

  private func make(_ begun: inout Begun, _ build: InstallationStatus.Ready) throws {
    let files = FileManager.default
    let generation = begun.generation
    let accountName = HostedRecord.accountName(generation)
    let folder = paths.home(ofVolume: accountName)
    if !files.fileExists(atPath: paths.heavyLock) {
      try RootFile.write(Data(), to: paths.heavyLock, mode: 0o444)
    }

    let account = try system.makeAccount(named: accountName, fullName: "Xinu Bot \(generation)")
    begun.accountUUID = account.uuid
    try begun.write(paths)
    guard !account.isAdmin, account.uid != operatorUid else {
      throw ActFault("macOS made an administrator, which nobody else's bot runs as")
    }

    try files.createDirectory(
      atPath: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    let key = paths.key(accountName)
    try system.makeKey(at: key)
    let volume = try system.makeVolume(
      named: HostedRecord.volumeName(generation), limitGB: Figures.diskGB, keyFile: key)
    begun.volumeUUID = volume.uuid
    try begun.write(paths)
    let label = HostPaths.openerLabel(accountName)
    try VolumeList.write(
      [
        ("account", accountName), ("uid", String(account.uid)), ("account-id", account.uuid),
        ("key", key), ("volume", volume.name), ("volume-id", volume.uuid), ("job", label),
        (VolumeList.hosted, String(generation)),
      ], to: paths.list(accountName))
    let place = paths.data(accountName)
    try files.createDirectory(
      atPath: place, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o555])
    try RootFile.write(
      Data(Opener.program(volume: volume.uuid, place: place, key: key).utf8),
      to: paths.opener(accountName), mode: 0o755)
    try RootFile.write(
      Opener.job(label: label, program: paths.opener(accountName)),
      to: paths.openerJob(accountName), mode: 0o644)
    try system.openVolume(volume, at: place, for: account, job: label)

    try files.createDirectory(
      atPath: paths.releases(generation), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o755])
    try bring(ownApp, build.version, generation)
    try pointCurrent(generation, to: build.version)

    for one in [paths.drop(generation), paths.statusFolder(generation)] {
      try files.createDirectory(
        atPath: one, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    }
    try system.give(account, folder: paths.statusFolder(generation))

    // Last but one: until it stands, nothing of this installation may start.
    let record = HostedRecord(
      generation: generation, accountUUID: account.uuid, uid: account.uid, account: accountName,
      volumeUUID: volume.uuid, dataRoot: place, releaseDir: paths.releases(generation),
      operatorName: begun.name,
      limits: .init(diskGB: Figures.diskGB, peakMB: Figures.peakMB, runs: Figures.runs),
      nightlyHour: (3 + generation) % 24)
    try registry.write(record, system)
    try system.startAtSignIn(account, app: "\(current(generation))/\(Self.appName)")
  }

  /// True when it was not there before.
  private func beginWarden() throws -> Bool {
    guard !FileManager.default.fileExists(atPath: paths.wardenJob) else { return false }
    // Whoever could change the app would else have a program of their own started as root.
    guard try system.isRootsAlone(app: ownApp) else {
      throw ActFault(
        "Others than root can change \(ownApp), and the part that watches over this Mac would run from it as root. Nothing was changed. Put the app in place with `scripts/install-mac.sh`, which gives it to root, and run this again"
      )
    }
    let program = "\(ownApp)/Contents/MacOS/xinu-warden"
    let job: [String: Any] = [
      "Label": HostPaths.wardenLabel, "ProgramArguments": [program], "RunAtLoad": true,
      "KeepAlive": true, "ProcessType": "Background", "ThrottleInterval": 10,
    ]
    let plist = try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
    try RootFile.write(plist, to: paths.wardenJob, mode: 0o644)
    try system.startJob(paths.wardenJob, label: HostPaths.wardenLabel)
    return true
  }
}

/// Root's list beside a volume, in the form of `home-setup.sh`: a word and its value in each line, and last the digest of the
/// lines above. Xinu Host reads the identity of its volume there. The word `hosted` says whose it is even when the record is
/// gone, so an account that was made for somebody else never begins as the operator's own.
public enum VolumeList {
  static let hosted = "hosted"
  static func write(_ entries: [(String, String)], to path: String) throws {
    let lines = entries.map { "\($0.0)\t\($0.1)" }.joined(separator: "\n")
    let text = "\(lines)\ncheck\t\(SHA.hex(Data((lines + "\n").utf8)))\n"
    try RootFile.write(Data(text.utf8), to: path, mode: 0o644)
  }
  public static func value(_ word: String, in path: String) -> String? {
    guard let bytes = FileManager.default.contents(atPath: path) else { return nil }
    return String(decoding: bytes, as: UTF8.self).split(separator: "\n")
      .first { $0.hasPrefix("\(word)\t") }
      .map { String($0.dropFirst(word.count + 1)) }
  }
  public static func isHosted(_ account: String, _ paths: HostPaths = .standard) -> Bool {
    value(hosted, in: paths.list(account)) != nil
  }
}

/// What opens the volume when the Mac starts, as for every installation (R-561). The secret goes in by a file and never as an
/// argument, and nothing on the volume can become root.
enum Opener {
  static func quoted(_ text: String) -> String {
    "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'"
  }
  static func program(volume: String, place: String, key: String) -> String {
    """
    #!/bin/sh
    # Opens the volume of a hosted Xinu Bot when the Mac starts, and ends (R-561). Made by xinu-install, which takes it away.
    set -u
    export PATH=/usr/bin:/bin:/usr/sbin:/sbin
    volume=\(quoted(volume))
    place=\(quoted(place))
    key=\(quoted(key))
    n=0
    while [ "$n" -le 30 ]; do
      [ "$n" -eq 0 ] || sleep 2
      n=$((n + 1))
      device=$(diskutil info -plist "$volume" | plutil -extract DeviceNode raw -o - -) || continue
      at=$(mount | awk -v d="$device on " 'index($0, d) == 1 { sub(/ \\([^(]*$/, ""); print substr($0, length(d) + 1) }')
      case $at in
        "$place" | "/System/Volumes/Data$place") exit 0 ;;
        '') ;;
        *) diskutil unmount "$volume" || continue ;;
      esac
      diskutil apfs unlockVolume "$volume" -user disk -stdinpassphrase -nomount < "$key"
      mount -t apfs -o nobrowse,nosuid,nodev,nofollow "$device" "$place"
    done
    exit 1

    """
  }
  static func job(label: String, program: String) throws -> Data {
    let job: [String: Any] = ["Label": label, "ProgramArguments": [program], "RunAtLoad": true]
    return try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
  }
}
