import Foundation

/// One act that makes the whole of it, and undoes each step when a later one fails (R-249, point 1).
extension Command {
  func add(_ name: String) throws {
    if try beginWarden() {
      throw ActFault("this Mac is measured from now on. Come back after a day of its usual work")
    }
    let entries = try registry.entries()
    if entries.contains(where: { if case .damaged = $0 { true } else { false } }) {
      throw ActFault("a record in the registry is damaged. Nothing was changed")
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
      var undo: [() throws -> Void] = []
      do {
        try make(generation, name, build, &undo)
      } catch {
        for step in undo.reversed() { try? step() }
        // The number is spent: whatever could not be undone is never taken for the next one.
        try registry.retire(generation, at: system.now())
        if let fault = error as? ActFault {
          throw ActFault("\(fault.description). What had been made was taken away again")
        }
        throw error
      }
    }
    talk.say("number \(generation) is made. What only you can do now:")
    talk.say(
      "  1. Sign in to \(accountName) at this Mac once, not to iCloud, and choose a folder for its backups in Xinu Host there"
    )
    talk.say(
      "  2. Lock the screen and do not sign out. After each restart of this Mac, sign in there again"
    )
    talk.say(
      "  3. `xinu-install invite \(generation)` gives the invitation for the person. Send it to them"
    )
    talk.say("  4. When they join, read them the code that Xinu Host shows in that account")
  }

  private func make(
    _ generation: Int, _ name: String, _ build: InstallationStatus.Ready,
    _ undo: inout [() throws -> Void]
  ) throws {
    let files = FileManager.default
    let accountName = HostedRecord.accountName(generation)
    let folder = paths.home(ofVolume: accountName)
    if !files.fileExists(atPath: paths.heavyLock) {
      try RootFile.write(Data(), to: paths.heavyLock, mode: 0o444)
    }

    let account = try system.makeAccount(named: accountName, fullName: "Xinu Bot \(generation)")
    undo.append { [self] in try system.deleteAccount(account) }
    guard !account.isAdmin, account.uid != operatorUid else {
      throw ActFault("macOS made an administrator, which nobody else's bot runs as")
    }

    try files.createDirectory(
      atPath: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
    undo.append { try files.removeItem(atPath: folder) }
    let key = paths.key(accountName)
    try system.makeKey(at: key)
    let volume = try system.makeVolume(
      named: HostedRecord.volumeName(generation), limitGB: Figures.diskGB, keyFile: key)
    undo.append { [self] in try system.deleteVolume(volume) }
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
    undo.append { [self] in
      try? system.endJob(label)
      try files.removeItem(atPath: paths.openerJob(accountName))
    }
    try system.openVolume(volume, at: place, for: account, job: label)

    try files.createDirectory(
      atPath: paths.releases(generation), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o755])
    undo.append { [self] in try files.removeItem(atPath: paths.releases(generation)) }
    try bring(ownApp, build.version, generation)
    try pointCurrent(generation, to: build.version)

    for one in [paths.drop(generation), paths.statusFolder(generation)] {
      try files.createDirectory(
        atPath: one, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o755])
      undo.append { try files.removeItem(atPath: one) }
    }
    try system.give(account, folder: paths.statusFolder(generation))

    // Last but one: until it stands, nothing of this installation may start.
    let record = HostedRecord(
      generation: generation, accountUUID: account.uuid, uid: account.uid, account: accountName,
      volumeUUID: volume.uuid, dataRoot: place, releaseDir: paths.releases(generation),
      operatorName: name,
      limits: .init(diskGB: Figures.diskGB, peakMB: Figures.peakMB, runs: Figures.runs),
      nightlyHour: (3 + generation) % 24)
    try registry.write(record, system)
    try system.startAtSignIn(account, app: "\(current(generation))/\(Self.appName)")
  }

  /// True when it was not there before.
  private func beginWarden() throws -> Bool {
    guard !FileManager.default.fileExists(atPath: paths.wardenJob) else { return false }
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
