import Darwin
import Foundation
import HelperCore

/// What a process holds and has used.
public struct ProcessUse: Sendable, Equatable {
  public var bytes: Int
  public var processorSeconds: Double
  public init(bytes: Int, processorSeconds: Double) {
    self.bytes = bytes
    self.processorSeconds = processorSeconds
  }

  /// Nil when it is gone, or is not ours.
  public static func of(_ pid: Int32) -> Self? {
    var info = rusage_info_v4()
    let status = withUnsafeMutablePointer(to: &info) { pointer in
      pointer.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
        proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
      }
    }
    var unit = mach_timebase_info_data_t()
    guard status == 0, mach_timebase_info(&unit) == KERN_SUCCESS, unit.denom > 0 else { return nil }
    let ticks = Double(info.ri_user_time) + Double(info.ri_system_time)
    return Self(
      bytes: Int(clamping: info.ri_phys_footprint),
      processorSeconds: ticks * Double(unit.numer) / Double(unit.denom) / 1e9)
  }
}

/// Looks after a daemon that runs and does not work, and tells the owner's phones when it stays down (R-562). One that ends
/// by itself is started again by the supervisor.
public actor DaemonWatch {
  static let every: Double = 30
  static let mostUnanswered = 4
  /// One that never answered may be at a long piece of work of its start.
  static let mostUnansweredAtStart = 30
  static let much = 400 * 1024 * 1024
  static let muchLasts: Double = 5 * 60
  static let tooMuch = 1024 * 1024 * 1024
  static let mostReplaced = 6
  static let day: Double = 24 * 60 * 60
  /// How long another program may hold what the daemon needs before the owner hears of it.
  static let busyLasts: Double = 10 * 60
  static let ringAgain: Double = 5 * 60
  static let portsEvery: Double = 15 * 60

  public struct Parts: Sendable {
    public var look: @Sendable () async -> HostView
    public var pid: @Sendable () async -> Int32?
    public var replace: @Sendable (Int32) async -> Void
    public var sawPorts: @Sendable ([String]?) -> Void
    public var bell: AlarmBell
    public var notes: WatchNotes
    public var ports: OpenPorts
    public var notices: any Notifying
    public var clock: any HostClock
    public var use: @Sendable (Int32) -> ProcessUse?
    public init(
      core: HostCore, bell: AlarmBell, notes: WatchNotes, ports: OpenPorts,
      notices: any Notifying, clock: any HostClock
    ) {
      self.init(
        look: { await core.look() }, pid: { await core.supervisor.pid },
        replace: { await core.supervisor.replace($0) },
        sawPorts: { core.monitor.saw(openPorts: $0) }, bell: bell, notes: notes, ports: ports,
        notices: notices, clock: clock, use: { ProcessUse.of($0) })
    }
    init(
      look: @escaping @Sendable () async -> HostView,
      pid: @escaping @Sendable () async -> Int32?,
      replace: @escaping @Sendable (Int32) async -> Void,
      sawPorts: @escaping @Sendable ([String]?) -> Void, bell: AlarmBell, notes: WatchNotes,
      ports: OpenPorts, notices: any Notifying, clock: any HostClock,
      use: @escaping @Sendable (Int32) -> ProcessUse?
    ) {
      self.look = look
      self.pid = pid
      self.replace = replace
      self.sawPorts = sawPorts
      self.bell = bell
      self.notes = notes
      self.ports = ports
      self.notices = notices
      self.clock = clock
      self.use = use
    }
  }

  private let parts: Parts
  private var watched: Int32?
  private var unanswered = 0
  private var muchSince: Date?
  private var replaced: [Date] = []
  /// It was replaced too often, and the one that runs now is left alone.
  private var hasGivenUp = false
  private var busySince: Date?
  private var ringsFrom = Date.distantPast
  private var portsFrom = Date.distantPast

  public init(_ parts: Parts) { self.parts = parts }

  public func run() async {
    while (try? await parts.clock.sleep(seconds: Self.every)) != nil { await look() }
  }

  func look() async {
    let view = await parts.look()
    let pid = await parts.pid()
    if pid != watched {
      (watched, unanswered, muchSince, hasGivenUp) = (pid, 0, nil, false)
      portsFrom = .distantPast
    }
    if let pid { await judge(view, pid) }
    await ring(view.state)
    if pid != nil, view.state == .serving, parts.clock.now() >= portsFrom {
      portsFrom = parts.clock.now().addingTimeInterval(Self.portsEvery)
      parts.sawPorts(await parts.ports.read())
    }
  }

  private func judge(_ view: HostView, _ pid: Int32) async {
    let now = parts.clock.now()
    unanswered = view.state == .silent ? unanswered + 1 : 0
    let most = view.hasAnswered ? Self.mostUnanswered : Self.mostUnansweredAtStart
    if unanswered >= most {
      return await replace(pid, "It did not answer \(unanswered) questions, one every 30 seconds.")
    }
    // Before it serves, or while it is being stopped, its memory says nothing.
    guard view.state == .serving || view.state == .silent, let use = parts.use(pid),
      use.bytes > Self.much
    else {
      muchSince = nil
      return
    }
    let since = muchSince ?? now
    muchSince = since
    let megabytes = use.bytes / 1_048_576
    if use.bytes > Self.tooMuch {
      await replace(pid, "It held \(megabytes) MB of memory.")
    } else if now.timeIntervalSince(since) >= Self.muchLasts, view.status?.atWork == 0 {
      await replace(
        pid, "It held \(megabytes) MB of memory for five minutes, with no work under way.")
    }
  }

  private func replace(_ pid: Int32, _ why: String) async {
    let now = parts.clock.now()
    replaced.removeAll { now.timeIntervalSince($0) >= Self.day }
    guard replaced.count < Self.mostReplaced else {
      guard !hasGivenUp else { return }
      hasGivenUp = true
      _ = await parts.notices.show(
        title: noticeTitle("daemon_trouble"),
        text:
          "Xinu Bot was started anew \(Self.mostReplaced) times in a day and is in trouble again. "
          + "Xinu Host leaves it alone now. The folder logs in its data folder says why.")
      return
    }
    replaced.append(now)
    // First, as nothing of it is left after the end.
    await parts.notes.write(why, pid: pid, use: parts.use(pid), at: now)
    await parts.replace(pid)
    (unanswered, muchSince) = (0, nil)
  }

  private func ring(_ state: HostState) async {
    let now = parts.clock.now()
    if case .busy = state { busySince = busySince ?? now } else { busySince = nil }
    let news: AlarmBell.News
    switch state {
    case .down, .notOurs: news = .down
    case .silent where hasGivenUp: news = .down
    case .busy where now.timeIntervalSince(busySince ?? now) >= Self.busyLasts: news = .down
    case .serving: news = .back
    default: return
    }
    guard now >= ringsFrom else { return }
    if await !parts.bell.tell(news) { ringsFrom = now.addingTimeInterval(Self.ringAgain) }
  }
}

/// What is written down of a daemon before it is replaced: files in `logs/`, for this Mac alone.
public struct WatchNotes: Sendable {
  static let most = 6
  static let largestSample = 256 * 1024
  static let lastLines = 64 * 1024

  private let logs: URL
  private let commands: any CommandRunner
  public init(logs: URL, commands: any CommandRunner) {
    self.logs = logs
    self.commands = commands
  }

  /// A note that cannot be written holds up nothing.
  func write(_ why: String, pid: Int32, use: ProcessUse?, at now: Date) async {
    // It reads the stacks of a program of this account, unless macOS protects that program.
    let sample = await commands.run("/usr/bin/sample", ["\(pid)", "2", "-file", "/dev/stdout"])
    let figures =
      use.map {
        "\($0.bytes / 1_048_576) MB of memory, \(Int($0.processorSeconds)) s of processor time"
      } ?? "not known"
    let text = [
      "\(now.formatted(.iso8601)) \(why)", "Figures: \(figures).", "", "Where it stood:",
      sample.map {
        String(decoding: Data($0.output.utf8).prefix(Self.largestSample), as: UTF8.self)
      }
        ?? "macOS did not say.",
      "", "Its last lines:", lastOfLog(),
    ].joined(separator: "\n")
    let manager = FileManager.default
    let stamp = now.formatted(.iso8601).replacing(":", with: "-")
    let file = logs.appending(path: "\(Self.prefix)\(stamp).txt")
    _ = manager.createFile(
      atPath: file.path(percentEncoded: false), contents: Data(text.utf8),
      attributes: [.posixPermissions: 0o600])
    let all = (try? manager.contentsOfDirectory(at: logs, includingPropertiesForKeys: nil)) ?? []
    let old = all.filter { $0.lastPathComponent.hasPrefix(Self.prefix) }
      .sorted { $0.lastPathComponent > $1.lastPathComponent }.dropFirst(Self.most)
    for file in old { try? manager.removeItem(at: file) }
  }
  private static let prefix = "replaced-"

  private func lastOfLog() -> String {
    guard let file = try? FileHandle(forReadingFrom: logs.appending(path: "daemon.log")),
      let size = try? file.seekToEnd()
    else { return "" }
    defer { try? file.close() }
    let from = size > UInt64(Self.lastLines) ? size - UInt64(Self.lastLines) : 0
    guard (try? file.seek(toOffset: from)) != nil, let data = try? file.readToEnd() else {
      return ""
    }
    return String(decoding: data, as: UTF8.self)
  }
}

/// Which ports of this Mac the daemon and the link hold open for others. None is what it should be (R-351).
public struct OpenPorts: Sendable {
  private let run: RunFolder
  private let commands: any CommandRunner
  public init(run: RunFolder, commands: any CommandRunner) {
    self.run = run
    self.commands = commands
  }

  /// Nil when macOS did not say.
  func read() async -> [String]? {
    let groups = run.records().all.filter(\.group).map { "\($0.pid)" }
    guard !groups.isEmpty else { return [] }
    let answer = await commands.run(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-iTCP", "-sTCP:LISTEN", "-g", groups.joined(separator: ","), "-Fn"])
    // It ends with 1 when it found none.
    guard let answer, answer.status == 0 || (answer.status == 1 && answer.output.isEmpty) else {
      return nil
    }
    return Self.open(answer.output)
  }

  /// Every address that is not of this Mac alone.
  static func open(_ output: String) -> [String] {
    let names = output.split(separator: "\n").filter { $0.hasPrefix("n") }.map { $0.dropFirst() }
    let own = ["127.0.0.1:", "[::1]:", "localhost:"]
    return Set(names.filter { name in !own.contains { name.hasPrefix($0) } }.map(String.init))
      .sorted()
  }
}
