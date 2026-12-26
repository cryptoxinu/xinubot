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
  public var making: MakingView? { run?.making }

  /// Asks Apple which macOS a guest would get, for the checks of the page. Only `xinu-vm` may ask that.
  public func lookForImage() async {
    if let image, isFresh(image.at) { return }
    guard hasDaemon.withLock({ $0 }), !parts.run.isStopped,
      let (process, record) = try? launch(as: "image", in: MachineSandbox(work: .look))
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

  /// Makes the one guest for this space, and returns once it stands or nothing of it is left. `attempt`: the place that the
  /// daemon has kept free for it.
  public func make(space: String, attempt: Int, memoryMb: Int, cpus: Int) async throws -> MakingEnd
  {
    guard Self.isSpace(space) else {
      throw HelperFailure(.invalidArgument, "a space has a plain name")
    }
    guard let disk = parts.place().disk else {
      throw HelperFailure(.unsupported, "the volume of this Mac is not open")
    }
    let vm = MachinePlace.vm(in: disk)
    try Self.prepare(vm)
    guard let kit = await parts.kit(vm) else {
      throw HelperFailure(.toolFailed, "the disk with its helper could not be made")
    }
    guard try placeForStart().guest == nil else {
      throw HelperFailure(.conflict, "there is a Mac already")
    }
    try? GuestFolder.sweep(vm)
    let login = GuestLogin.new()
    try parts.keepLogin(space, login.password)
    let files = GuestFolder(root: vm.appending(path: space, directoryHint: .isDirectory))
    let (process, record) = try launch(
      as: "machine",
      in: MachineSandbox(work: .make, folder: Disk.path(files.root), kit: Disk.path(kit)))
    lastMade = nil
    run = Run(attempt: attempt, process: process, stage: .making, making: .init(step: .image))
    send(
      .make(
        attempt: attempt, folder: Disk.path(files.root),
        size: GuestSize(memoryMb: UInt64(max(memoryMb, 0)), cpus: cpus), kit: Disk.path(kit),
        login: login))
    let softening = Task {
      // The process of the system that holds the disk is another one for the installer and for the first start.
      while !Task.isCancelled, self.run?.attempt == attempt {
        _ = self.parts.soften(files.fresh.appending(path: GuestFolder.disk), process.pid)
        try? await self.parts.clock.sleep(seconds: Self.softenMakingEvery)
      }
    }
    let task = Task { await follow(process, record) }
    following = task
    await task.value
    softening.cancel()
    // It may have been ended by force before it could take its files away.
    let end = lastMade ?? .not(.closed)
    if case .not = end {
      if !files.isMade { try? files.delete() }
      try? parts.keepLogin(space, nil)
    }
    return end
  }

  /// The owner gives it up.
  public func stopMaking() {
    guard let run, run.making != nil else { return }
    stop(run.attempt, byForce: false)
  }

  /// Everything in the guest since it was set up is lost.
  public func goBack() async throws {
    try await change { guest in
      try guest.files.clean()
      try guest.files.goBack(to: .setup)
    }
  }

  /// The guest with its copies. Its space may get another one then.
  public func delete() async throws {
    let space = try await change { guest in
      try guest.files.delete()
      return guest.space
    }
    try? parts.keepLogin(space, nil)
  }

  private func change<T: Sendable>(
    _ work: @escaping @Sendable (MachinePlace.Guest) throws -> T
  ) async throws -> T {
    guard let guest = try placeForChange().guest else {
      throw HelperFailure(.notFound, "there is no Mac here")
    }
    isChanging = true
    defer { isChanging = false }
    // Deleting a large file takes its time, and nobody else waits for that.
    return try await Task.detached {
      do { return try work(guest) } catch {
        throw HelperFailure(.toolFailed, "its files could not be changed")
      }
    }.value
  }

  func takeMaking(_ report: Report, _ attempt: Int) {
    switch report {
    case .making(attempt, let step, let percent):
      run?.making = MakingView(step: step, percent: percent)
    case .made(attempt, let os):
      run?.made = .made(os: os)
      run?.mayEnd = true
    case .notMade(attempt, let fault):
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
