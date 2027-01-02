import Foundation
import HelperCore
import MacCore

/// How far the making of a bot's Mac is, for the page at the Mac.
public struct MakingView: Sendable, Equatable {
  public var step: MakingStep
  public var percent: Int?

  public init(step: MakingStep, percent: Int? = nil) {
    self.step = step
    self.percent = percent
  }
}

/// The place that a daemon keeps free for a making. It counts only while that same daemon speaks with us.
public struct KeptPlace: Sendable, Equatable {
  public let attempt: Int
  public let daemon: Int

  public init(attempt: Int, daemon: Int) {
    self.attempt = attempt
    self.daemon = daemon
  }
}

public enum MakingEnd: Sendable, Equatable {
  case made(os: String)
  case not(MakingFault)
}

/// What only the owner at this Mac can do, after they have shown who they are: make the bot's Mac, set it back and delete it
/// (L60, rules 2, 4, 6 and 14). The daemon has no order for any of it.
extension MachineKeeper {
  /// How long Apple's answer counts.
  static let imageAge: Double = 60 * 60
  static let imagePatience: Double = 60
  static let softenMakingEvery: Double = 10

  func isFresh(_ at: Date) -> Bool {
    (0..<Self.imageAge).contains(parts.clock.now().timeIntervalSince(at))
  }

  /// Whose the guest is, if there is one.
  public var space: String? { parts.place().guest?.space }

  /// How far it is. Nil while nothing is made.
  public var making: MakingView? {
    asked?.isMaking == true ? MakingView(step: .image) : run?.making
  }

  /// Asks Apple which macOS a guest would get, for the checks of the page. Only `xinu-vm` may ask that.
  public func lookForImage(retry: Bool = false) async {
    guard !imageBusy, asked == nil, run == nil, !isChanging else { return }
    if !retry, let image, isFresh(image.at) { return }
    if !retry, let imageRetry, imageRetry > parts.clock.now() { return }
    imageBusy = true
    image = nil
    defer {
      imageBusy = false
      if image == nil {
        imageRetry = parts.clock.now().addingTimeInterval(retryDelay)
        retryDelay = min(600, retryDelay * 2)
      } else {
        imageRetry = nil
        retryDelay = 30
      }
    }
    guard daemon != nil, !parts.run.isStopped,
      let (process, record) = try? launch(as: .image, in: MachineSandbox(work: .look))
    else { return }
    if let line = try? JSONEncoder().encode(Order.look) { process.channel.send(line) }
    let limit = Task { [clock = parts.clock] in
      guard (try? await clock.sleep(seconds: Self.imagePatience)) != nil else { return }
      process.channel.close(.exit)
    }
    for await line in process.channel.lines {
      if case .image(let os?)? = try? JSONDecoder().decode(Report.self, from: line) {
        image = (os, parts.clock.now())
      }
    }
    limit.cancel()
    await process.end(within: LinkKeeper.orderly, parts.clock)
    parts.run.settle(record, parts.table)
  }

  /// Makes the one guest for this space, and returns once it stands or nothing of it is left.
  public func make(space: String, in kept: KeptPlace, memoryMb: Int, cpus: Int) async throws
    -> MakingEnd
  {
    guard Self.isSpace(space) else {
      throw HelperFailure(.invalidArgument, "a space has a plain name")
    }
    let size = try Self.size(memoryMb, cpus)
    guard kept.attempt != last?.attempt else {
      throw HelperFailure(.conflict, "it was stopped before it began")
    }
    let place = try placeForStart()
    guard let disk = place.disk, place.guest == nil else {
      throw HelperFailure(.conflict, "there is a Mac already")
    }
    let ask = Asked(attempt: kept.attempt, isMaking: true, daemon: kept.daemon)
    asked = ask
    defer {
      if asked == ask {
        asked = nil
        last = (ask.attempt, true)
      }
    }
    let vm = MachinePlace.vm(in: disk)
    guard await clear(vm) else {
      throw HelperFailure(.toolFailed, "what an earlier try has left could not be removed")
    }
    guard asked == ask, parts.place().disk == disk else {
      throw HelperFailure(.conflict, "setup was interrupted")
    }
    try Self.prepare(vm)
    remember(.image, in: vm)
    guard let kit = await parts.kit(vm) else {
      throw HelperFailure(.toolFailed, "the disk with its helper could not be made")
    }
    // Meanwhile a Stop, a Pause or the end of the daemon may have come.
    let current = try placeForStart(of: ask)
    guard current.disk == disk, current.guest == nil else {
      throw HelperFailure(.conflict, "there is a Mac already")
    }
    let volume = current.kind == .open ? Disk.size(at: disk) : nil
    let login = GuestLogin.new()
    let files = GuestFolder(root: vm.appending(path: space, directoryHint: .isDirectory))
    let process: any RunningDaemon
    let record: ProcessRecord
    do { try files.reserve(exclusive: true) } catch {
      throw HelperFailure(.conflict, "the folder is already taken or cannot be made")
    }
    do {
      // The folder comes first: whatever cuts this short, the next look finds it and takes the password away with it.
      try parts.keepLogin(space, login.password)
      (process, record) = try launch(
        as: .machine,
        in: MachineSandbox(work: .make, folder: Disk.path(files.root), kit: Disk.path(kit)))
    } catch {
      forget(files)
      throw error as? HelperFailure ?? HelperFailure(.toolFailed, "its files could not be written")
    }
    asked = nil
    lastMade = nil
    run = Run(attempt: kept.attempt, process: process, stage: .making, making: .init(step: .image))
    send(
      .make(
        attempt: kept.attempt, folder: Disk.path(files.root), size: size,
        diskBytes: GuestFolder.newDiskBytes(onVolumeOf: volume), kit: Disk.path(kit), login: login))
    let softening = Task {
      // The process of the system that holds the disk is another one for the installer and for the first start.
      while !Task.isCancelled, self.run?.attempt == kept.attempt {
        _ = self.parts.soften(files.fresh.appending(path: GuestFolder.disk), process.pid)
        try? await self.parts.clock.sleep(seconds: Self.softenMakingEvery)
      }
    }
    let disks = [files.fresh, files.live].map { $0.appending(path: GuestFolder.disk) }
    let task = Task {
      // It may have been ended by force before it could take its files away. One that stands is never touched.
      await follow(process, record, on: disks) { forget(files) }
    }
    following = task
    await task.value
    softening.cancel()
    // What stands on the disk counts, also when its program ended before it could say so.
    if files.isMade {
      forgetStep(in: vm)
      return .made(os: files.os ?? "")
    }
    if case .not(let fault)? = lastMade { return .not(fault) }
    return .not(.closed)
  }

  /// Nothing of it stays, no file and no password, unless it was whole already and only its last steps are missing. What
  /// cannot be done now is looked for again.
  private func forget(_ files: GuestFolder) {
    do {
      switch files.state {
      case .unfinished: try files.delete(removeLogin: removeLogin)
      case .unpublished: try files.finish()
      case .absent, .damaged, .complete: return
      }
    } catch {
      cleared = nil
      cleanupPending = true
    }
  }

  nonisolated private func removeLogin(_ space: String) throws {
    guard Self.isSpace(space) else { throw CopyFault.notWhole }
    try parts.keepLogin(space, nil)
  }

  /// A making that was cut short with this Mac has left up to 54 GB, and the next one would find no room beside them. So
  /// they go before anybody looks how much is free, also those of the other space.
  func clearLeftovers() async {
    guard let disk = parts.place().disk, cleared != disk, (try? placeForChange()) != nil else {
      return
    }
    isChanging = true
    defer { isChanging = false }
    if await clear(MachinePlace.vm(in: disk)) { cleared = disk }
  }

  private func clear(_ vm: URL) async -> Bool {
    // Removing a large file takes its time, and nobody else waits for that.
    let done = await Task.detached { [self] in
      (try? GuestFolder.sweep(vm, removeLogin: removeLogin)) != nil
    }.value
    cleanupPending = !done
    if !done { cleared = nil }
    return done
  }

  /// The owner gives it up.
  public func stopMaking() {
    if let asked, asked.isMaking { return stop(asked.attempt, byForce: false) }
    if let run, run.making != nil { stop(run.attempt, byForce: false) }
  }

  /// Everything in the guest since that copy is lost.
  public func goBack(to copy: CopyName = .setup) async throws {
    try await change { guest in
      guard guest.files.kept.contains(copy) else { throw CopyFault.notWhole }
      try guest.files.clean()
      try guest.files.goBack(to: copy)
    }
    warning = nil
  }

  /// The guest with its copies. Its space may get another one then.
  public func delete() async throws {
    try await change { [self] guest in
      do { try guest.files.delete(removeLogin: removeLogin) } catch {
        throw DeletionFailed()
      }
    }
    warning = nil
  }

  private struct DeletionFailed: Error {}

  private func change<T: Sendable>(
    _ work: @escaping @Sendable (MachinePlace.Guest) throws -> T
  ) async throws -> T {
    guard let guest = try placeForChange().guest else {
      throw HelperFailure(.notFound, "there is no Mac here")
    }
    isChanging = true
    defer { isChanging = false }
    // Deleting a large file takes its time, and nobody else waits for that.
    do {
      return try await Task.detached { try work(guest) }.value
    } catch is DeletionFailed {
      cleared = nil
      cleanupPending = guest.files.state == .absent
      // Only a renamed guest can be swept automatically. Otherwise the owner must retry.
      if !cleanupPending { warning = "Deletion could not finish. Check the files and password." }
      throw HelperFailure(.toolFailed, "deletion could not finish. Check the files and password")
    } catch {
      throw HelperFailure(.toolFailed, "its files could not be changed")
    }
  }

  func takeMaking(_ report: Report, _ attempt: Int) {
    switch report {
    case .making(attempt, let step, let percent):
      if run?.making?.step != step, let disk = parts.place().disk {
        remember(step, in: MachinePlace.vm(in: disk))
      }
      run?.making = MakingView(step: step, percent: percent)
    case .made(attempt, let os):
      run?.made = .made(os: os)
      run?.mayEnd = true
    case .notMade(attempt, let fault):
      if let step = run?.making?.step, let disk = parts.place().disk {
        remember(step, fault: fault, in: MachinePlace.vm(in: disk))
      }
      run?.made = .not(fault)
      if fault != .closed { run?.hasFailed = true }
      run?.mayEnd = true
    default: return
    }
    tellWaiting()
  }

  /// As in the folder's name.
  static func isSpace(_ name: String) -> Bool {
    (1...64).contains(name.utf8.count) && name.first != "."
      && name.utf8.allSatisfy {
        (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45
          || $0 == 95
      }
  }

  /// For this account only, and in no backup: a guest is made anew and holds nothing that is only there.
  static func prepare(_ vm: URL) throws {
    do {
      try FileManager.default.createDirectory(
        at: vm, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      var (folder, values) = (vm, URLResourceValues())
      values.isExcludedFromBackup = true
      try folder.setResourceValues(values)
    } catch {
      throw HelperFailure(.toolFailed, "the folder for this Mac could not be made")
    }
  }
}
