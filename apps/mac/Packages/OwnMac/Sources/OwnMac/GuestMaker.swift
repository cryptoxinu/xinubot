import Foundation
import HelperCore
import MacCore

/// A macOS that Apple offers for a guest.
public struct AppleImage: Equatable, Sendable {
  public var url: URL
  public var os: String
  /// The smallest guest that it runs in.
  public var needs: GuestSize

  public init(url: URL, os: String, needs: GuestSize) {
    self.url = url
    self.os = os
    self.needs = needs
  }

  /// Apple's own addresses. An image comes from nowhere else, also not by way of another address.
  public static func isApples(_ url: URL) -> Bool {
    guard url.scheme == "https", url.user() == nil, let host = url.host()?.lowercased() else {
      return false
    }
    return ["apple.com", "cdn-apple.com"].contains { host == $0 || host.hasSuffix("." + $0) }
  }
}

/// How the guest of the first start came to its end.
public enum FirstEnd: Sendable {
  /// It shut down in order.
  case off
  case failed
  /// The owner closed its window. It still runs then.
  case closed
}

/// What making a guest needs of the framework and the net, or what a test plays of it.
@MainActor public protocol MakingTools: AnyObject {
  typealias Percent = @MainActor (Int) -> Void
  /// The newest that this Mac can run. Nil: there is none.
  func newest() async throws -> AppleImage?
  func fetch(_ image: AppleImage, to file: URL, _ percent: @escaping Percent) async throws
  /// Makes the whole set in `set` from the image, and gives the macOS that is in it. Never with more than `size`: that much
  /// was kept free, and no more.
  func install(
    _ image: URL, into set: URL, size: GuestSize, _ percent: @escaping Percent
  ) async throws -> String
  /// The guest of its first start, in a window at this Mac.
  func first(
    _ set: URL, kit: URL, size: GuestSize, login: GuestLogin,
    ended: @escaping @MainActor (FirstEnd) -> Void
  ) throws -> any GuestMachine
}

/// Makes the one guest (L60, rules 4 and 6): Apple's image, the installation, the first start in a window in which the owner
/// installs our helper, and the copy `setup`. All of it lies under a name that nobody takes for a guest until it is whole,
/// and whatever ends it early leaves nothing that anybody could start.
@MainActor public final class GuestMaker {
  static let callEvery: Double = 1
  /// To shut down after the helper has spoken. It is the first time, so it may take longer than later.
  static let shutdown: Double = 180
  static let watchEvery: Double = 10
  /// To answer a connection. Later than that somebody else sits at that port, or nobody.
  static let answer: Double = 15
  /// What is left free where the guest lies. A write that fails harms its disk.
  static let leastFree = 2_000_000_000

  /// The longest that one step may take. A line of 10 Mbit loads the image in that time, and the owner may go for a walk.
  static func longest(_ step: MakingStep) -> Double {
    switch step {
    case .image: 2 * 60
    case .download: 8 * 60 * 60
    case .install: 2 * 60 * 60
    case .setUp: 4 * 60 * 60
    case .shutDown: 2 * shutdown
    }
  }

  public struct Parts {
    var tools: any MakingTools
    var clock: any HostClock
    /// Of this Mac. A guest that is newer does not start on it.
    var hostOs: OperatingSystemVersion
    /// Bytes that are free where this folder lies. Nil: nobody can say.
    var free: @MainActor (URL) -> Int?
    var report: @MainActor (Report) -> Void
    /// Ends this program.
    var leave: @MainActor () -> Void

    public init(
      tools: any MakingTools, clock: any HostClock, hostOs: OperatingSystemVersion,
      free: @escaping @MainActor (URL) -> Int? = GuestMaker.free,
      report: @escaping @MainActor (Report) -> Void, leave: @escaping @MainActor () -> Void
    ) {
      self.tools = tools
      self.clock = clock
      self.hostOs = hostOs
      self.free = free
      self.report = report
      self.leave = leave
    }
  }

  private struct Making {
    let attempt: Int
    let files: GuestFolder
    let kit: URL
    let size: GuestSize
    let login: GuestLogin
  }

  private let parts: Parts
  private var now: Making?
  private var isOver = false
  private var told: Report?
  private var machine: (any GuestMachine)?
  /// How the guest of the first start has ended.
  private var end: FirstEnd?
  /// Seconds of the step that is under way.
  private var waited: Double = 0

  public init(_ parts: Parts) { self.parts = parts }

  public func take(_ order: Order) {
    switch order {
    case .look: Task { await look() }
    case .make(let attempt, let folder, let size, let kit, let login):
      guard now == nil else { return }
      let files = GuestFolder(root: URL(filePath: folder, directoryHint: .isDirectory))
      let making = Making(
        attempt: attempt, files: files, kit: URL(filePath: kit), size: size, login: login)
      now = making
      Task { await make(making) }
      Task { await watch(making) }
    case .stop(let attempt), .pause(let attempt):
      if attempt == now?.attempt { giveUp(.closed) }
    default: return
    }
  }

  /// Nobody is there any more who could give an order.
  public func alone() {
    let mine = isOver ? nil : now?.files
    giveUp(.closed)
    if let mine, !mine.isMade { try? mine.delete() }
  }

  private func look() async {
    parts.report(.image(os: try? await parts.tools.newest()?.os))
    parts.leave()
  }

  private func make(_ making: Making) async {
    do throws(MakingFault) {
      let os = try await steps(making)
      guard !isOver else { return }
      isOver = true
      parts.report(.made(attempt: making.attempt, os: os))
      parts.leave()
    } catch {
      giveUp(error)
    }
  }

  /// Whatever hangs in a step, or fills the disk, ends with this program.
  private func watch(_ making: Making) async {
    while (try? await parts.clock.sleep(seconds: Self.watchEvery)) != nil, !isOver {
      waited += Self.watchEvery
      guard case .making(_, let step, _)? = told else { continue }
      if waited > Self.longest(step) { return giveUp(.late) }
      if isFull { return giveUp(.full) }
    }
  }

  private var isFull: Bool {
    guard let now, let free = parts.free(now.files.root) else { return false }
    return free < Self.leastFree
  }

  public nonisolated static func free(at folder: URL) -> Int? {
    let all = try? FileManager.default.attributesOfFileSystem(
      forPath: folder.path(percentEncoded: false))
    return (all?[.systemFreeSize] as? NSNumber)?.intValue
  }

  /// Xinu Host takes away whatever was made. The machine, if there is one, ends with this program, and its files have to lie
  /// where they are until it has: by them its process is found.
  private func giveUp(_ fault: MakingFault) {
    guard let now, !isOver else { return }
    isOver = true
    parts.report(.notMade(attempt: now.attempt, fault: fault))
    parts.leave()
  }

  private func steps(_ making: Making) async throws(MakingFault) -> String {
    let (files, tools) = (making.files, parts.tools)
    try or(.files) { try files.begin() }
    say(.image)
    guard let image = try? await tools.newest(), AppleImage.isApples(image.url) else {
      throw .noImage
    }
    guard !Self.isNewer(image.os, than: parts.hostOs) else { throw .newer }
    guard image.needs.memoryMb <= making.size.memoryMb, image.needs.cpus <= making.size.cpus else {
      throw .larger
    }
    try check()

    say(.download, 0)
    do { try await tools.fetch(image, to: files.image) { self.count(.download, $0) } } catch {
      throw why(error, or: .download)
    }
    try check()

    say(.install, 0)
    let os: String
    do {
      os = try await tools.install(files.image, into: files.fresh, size: making.size) {
        self.count(.install, $0)
      }
    } catch { throw why(error, or: .install) }
    try check()
    // Apple says one thing of its image and the image another: then it is not the one that was looked at.
    guard os == image.os else { throw .install }

    say(.setUp)
    try await setUp(making)
    try or(.files) { try files.finish() }
    return os
  }

  /// Until the owner has installed the helper, and the guest has shut down after that.
  private func setUp(_ making: Making) async throws(MakingFault) {
    let made: any GuestMachine
    do {
      made = try parts.tools.first(
        making.files.fresh, kit: making.kit, size: making.size, login: making.login
      ) { [weak self] in self?.ended($0) }
      machine = made
      try await made.start()
    } catch { throw .start }
    let answered = try await hello(of: made)
    // Whoever shuts it down before we ask for it has not set it up.
    guard let helper = answered, end == nil else { throw end == .failed ? .start : .closed }
    say(.shutDown)
    var asked: Double = 0
    while end == nil {
      try check()
      guard asked < Self.shutdown else { throw .shutDown }
      // Said again, as the first time may fall into the end of the installation.
      if let line = try? JSONEncoder().encode(HostWord(stop: true)) { helper.send(line) }
      try? await parts.clock.sleep(seconds: Self.callEvery)
      asked += Self.callEvery
    }
    try check()
    // One that broke down is nothing to go back to.
    guard end == .off else { throw .shutDown }
    machine = nil
  }

  private func ended(_ how: FirstEnd) {
    // It runs on until this program has left, so nothing of it may become a guest.
    if how == .closed { return giveUp(.closed) }
    end = end ?? how
  }

  /// The link to the helper, once it has spoken. Nil: the guest ended before that.
  private func hello(of machine: any GuestMachine) async throws(MakingFault) -> LineChannel? {
    while end == nil {
      try check()
      if let end = await machine.call(port: LinkPort.helper) {
        let channel = LineChannel(descriptor: end, longest: GuestWord.longest)
        // It answers this with its word.
        if let line = try? JSONEncoder().encode(HostWord(now: parts.clock.millis())) {
          channel.send(line)
        }
        let late = Task { [clock = parts.clock] in
          guard (try? await clock.sleep(seconds: Self.answer)) != nil, !Task.isCancelled else {
            return
          }
          channel.close(.exit)
        }
        defer { late.cancel() }
        for await line in channel.lines where GuestWord(line: line) != nil { return channel }
      }
      try? await parts.clock.sleep(seconds: Self.callEvery)
    }
    return nil
  }

  /// It was given up meanwhile. What that was for is said already.
  private func check() throws(MakingFault) { if isOver { throw .closed } }

  /// What the owner can do something about has words of its own.
  private func why(_ error: any Error, or fault: MakingFault) -> MakingFault {
    switch error {
    case let fault as MakingFault: return fault
    case DownloadFault.size: return .larger
    case DownloadFault.write(let code) where code != ENOSPC: return .files
    case DownloadFault.write, POSIXError.ENOSPC: return .full
    default: return isFull ? .full : fault
    }
  }

  private func or(_ fault: MakingFault, _ work: () throws -> Void) throws(MakingFault) {
    do { try work() } catch { throw fault }
  }

  private func say(_ step: MakingStep, _ percent: Int? = nil) {
    guard let now, !isOver else { return }
    let new = Report.making(attempt: now.attempt, step: step, percent: percent)
    guard new != told else { return }
    // A step begins without a number, or with none of it done.
    if (percent ?? 0) == 0 { waited = 0 }
    told = new
    parts.report(new)
  }

  /// A number that comes late, after a larger one or after the step, says nothing any more.
  private func count(_ step: MakingStep, _ percent: Int) {
    guard case .making(_, step, let last?) = told, percent > last else { return }
    say(step, percent)
  }

  /// `os` as in "27.0.1". What nobody can read counts as newer.
  static func isNewer(_ os: String, than host: OperatingSystemVersion) -> Bool {
    let numbers = os.split(separator: ".").map { Int($0) }
    guard (1...3).contains(numbers.count), !numbers.contains(nil) else { return true }
    let guest = numbers.compactMap { $0 } + Array(repeating: 0, count: 3 - numbers.count)
    let own = [host.majorVersion, host.minorVersion, host.patchVersion]
    return own.lexicographicallyPrecedes(guest)
  }
}
