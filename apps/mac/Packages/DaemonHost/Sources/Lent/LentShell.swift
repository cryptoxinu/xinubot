import Foundation
import HelperCore
import Synchronization

/// The commands of a bot in the folder that this Mac has lent it (R-730, point 6). They end with the loan, and so does all that
/// they have started.
public actor LentShell {
  /// Of what one command writes. The rest is counted and thrown away.
  static let mostKept = 4 * 1024 * 1024
  /// Of one answer.
  static let mostSaid = 20_000
  static let mostAtOnce = 4
  /// Of older ones what they wrote is not there any more.
  static let mostRemembered = 16
  static let looksEvery = 0.1

  public enum End: String, Sendable { case itself, time, stop }
  public struct Piece: Sendable, Equatable {
    public var text: String
    /// Where to read on.
    public var next: Int
    /// Of all that it has written.
    public var bytes: Int
    /// Nil while it runs.
    public var end: End?
    /// Only of one that ended by itself.
    public var code: Int?
  }

  private struct Job {
    let running: any RunningDaemon
    let written: Written
    var end: End?
    /// It is over, and `end` says how.
    var isOver = false
    var code: Int?
  }
  /// What a command writes. It comes from a queue of its own.
  private final class Written: Sendable {
    private let state = Mutex((kept: Data(), bytes: 0))
    func add(_ data: Data) {
      state.withLock { state in
        state.kept.append(data.prefix(LentShell.mostKept - state.kept.count))
        state.bytes += data.count
      }
    }
    func from(_ first: Int) -> (data: Data, bytes: Int) {
      state.withLock { ($0.kept.dropFirst(first).prefix(LentShell.mostSaid), $0.bytes) }
    }
  }

  private let folder: LentFolder
  private let scraps: URL
  private let clock: any HostClock
  private var jobs: [Int: Job] = [:]
  private var isOver = false

  /// `scraps`: a folder of this loan alone, which is made here and goes with it.
  public init(folder: LentFolder, scraps: URL, clock: any HostClock) {
    self.folder = folder
    self.scraps = scraps
    self.clock = clock
  }

  /// The first shell only holds the others. Beside the command waits one that ends the whole group as soon as Xinu Host lets go
  /// of the line, also when Xinu Host itself is gone. The command does not get that line.
  private static let holder = """
    exec 1>&2
    (exec 0<&3 3>&- 1>/dev/null 2>&1; read -r _; kill -KILL 0) &
    exec 3>&-
    PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH
    cd -- "$1" || exit 126
    /bin/sh -c "$2"
    """

  public func start(_ number: Int, _ command: String, minutes: Int) throws(HelperFailure) {
    guard !isOver, jobs[number] == nil,
      jobs.values.count(where: { !$0.isOver }) < Self.mostAtOnce
    else { throw HelperFailure(.conflict, "no other command can run now") }
    let written = Written()
    let running: any RunningDaemon
    do {
      try FileManager.default.createDirectory(
        at: scraps, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      let profile = LentSandbox.profile(
        folder: folder.path, scraps: SandboxText.real(scraps.path(percentEncoded: false)))
      running = try Launcher.start(
        LaunchPlan(
          lent: ["/bin/sh", "-c", Self.holder, "sh", folder.path, command], profile: profile,
          data: scraps), log: { written.add($0) })
    } catch { throw HelperFailure(.toolFailed, "no command could be started") }
    for old in jobs.keys.sorted().dropLast(Self.mostRemembered - 1) where jobs[old]?.isOver == true
    {
      jobs[old] = nil
    }
    jobs[number] = Job(running: running, written: written)
    let limit = Task { [clock] in
      guard (try? await clock.sleep(seconds: Double(minutes) * 60)) != nil else { return }
      self.cut(number, .time)
    }
    Task {
      let exit = await running.ended()
      limit.cancel()
      // The number of the group stays taken while one of it is there, and this is the very moment of the end.
      killpg(running.pid, SIGKILL)
      self.ended(number, exit.code)
    }
  }

  /// What it has written from this byte on. It waits so long for the end of the command.
  public func look(_ number: Int, from: Int, wait: Double) async throws(HelperFailure) -> Piece {
    let until = clock.now().addingTimeInterval(wait)
    while let job = jobs[number], !job.isOver, clock.now() < until {
      guard (try? await clock.sleep(seconds: Self.looksEvery)) != nil else { break }
    }
    guard let job = jobs[number] else { throw HelperFailure(.notFound, "there is no such command") }
    let (data, bytes) = job.written.from(from)
    let text = job.isOver ? data : Self.whole(data)
    return Piece(
      text: String(decoding: text, as: UTF8.self), next: min(from, bytes) + text.count,
      bytes: bytes, end: job.isOver ? job.end ?? .itself : nil,
      code: job.end == nil ? job.code : nil)
  }

  public func stop(_ number: Int) throws(HelperFailure) {
    guard jobs[number] != nil else { throw HelperFailure(.notFound, "there is no such command") }
    cut(number, .stop)
  }

  /// Everything of this loan goes. Nothing begins after it.
  public func end() async {
    isOver = true
    for number in jobs.keys { cut(number, .stop) }
    for job in jobs.values { _ = await job.running.ended() }
    jobs = [:]
    try? FileManager.default.removeItem(at: scraps)
  }

  private func cut(_ number: Int, _ why: End) {
    guard let job = jobs[number], !job.isOver, job.end == nil else { return }
    jobs[number]?.end = why
    job.running.signal(SIGKILL)
  }
  private func ended(_ number: Int, _ code: Int32?) {
    jobs[number]?.isOver = true
    jobs[number]?.code = code.map(Int.init)
  }

  /// Without the beginning of a letter whose end has not come yet.
  static func whole(_ data: Data) -> Data {
    for back in 1...3 where back <= data.count {
      let byte = data[data.index(data.endIndex, offsetBy: -back)]
      if byte & 0xC0 == 0x80 { continue }
      let length = byte >= 0xF0 ? 4 : byte >= 0xE0 ? 3 : byte >= 0xC0 ? 2 : 1
      return length > back ? Data(data.dropLast(back)) : data
    }
    return data
  }
}
