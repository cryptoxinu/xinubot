import Darwin
import Foundation
import HostLine
import MacCore

/// The programs that run in the account for work, and what each may use (L60, rules 40 to 46). It ends a program at a limit,
/// and never the guest.
actor WorkJobs {
  struct Limits: Sendable {
    /// Of all processes of a job together.
    var memory = Int(clamping: ProcessInfo.processInfo.physicalMemory / 2)
    var processes = 256
    var output = 64 * 1024 * 1024
    /// Below this the guest itself would suffer, so the work ends first.
    var diskFree = 2 * 1024 * 1024 * 1024
    /// Between two times that a folder is counted.
    var countEvery = 20
    /// A program that is asked to end has so many looks for it, each a twentieth of a second.
    var patience = 60
  }
  static let mostAtOnce = 4
  static let mostKept = 100
  static let mostSaid = 8 * 1024 * 1024
  /// How often is looked whether a program has ended, and with how many of these comes a look at the limits.
  static let lookEvery: Double = 0.25
  static let looks = 4

  private struct Job {
    let order: WorkOrder
    let session: pid_t
    var known: Set<WorkProcess> = []
    /// Seconds in which it did not stand still.
    var ran = 0
    var counted = 0
    var said = Data()
    /// The end at which it reads.
    var input: Int32 = -1
    var cause: WorkEnd?
    var isEnding = false
    var seen = WorkSeen(state: .running)
  }

  private let place: WorkPlace
  private let limits: Limits
  private let clock: any HostClock
  private let uid: uid_t
  /// The whole account is ours, so whatever runs in it and belongs to nobody is ended. False in a test, which shares it.
  private let isOwn: Bool
  private let way: UInt16?
  private var jobs: [String: Job] = [:]
  private var order: [String] = []
  private var isFrozen = false
  private var watching: Task<Void, Never>?
  /// How the walls were found, since the last awakening.
  private var isClosed: Bool?
  private var tick = 0

  init(
    place: WorkPlace, clock: any HostClock, uid: uid_t = getuid(), isOwn: Bool, way: UInt16?,
    limits: Limits = Limits()
  ) {
    self.place = place
    self.clock = clock
    self.uid = uid
    self.isOwn = isOwn
    self.way = way
    self.limits = limits
  }

  /// The guest was awakened, or the helper of the host is another one: the walls are tried again.
  func awakened() { isClosed = nil }

  // MARK: What is asked

  func begin(_ named: [String], _ projects: [String], other port: UInt16) async -> WorkSays {
    for id in running where !named.contains(id) { await end(id, .stopped) }
    let gone = order.filter { !named.contains($0) && !projects.contains(jobs[$0]!.order.project) }
    let old = order.filter { jobs[$0]?.seen.state == .over }.dropLast(Self.mostKept)
    forget(gone + old)
    let used = running.compactMap { jobs[$0]?.order.project }
    place.keep(projects + used)
    let isClosed: Bool
    if let known = self.isClosed {
      isClosed = known
    } else {
      isClosed = await tryWalls(port)
      self.isClosed = isClosed
    }
    return .ready(isClosed: isClosed, jobs: named.filter { jobs[$0] != nil })
  }

  func start(_ order: WorkOrder) throws(DeskFault) {
    guard WorkId.isJob(order.job), WorkId.isProject(order.project), !order.argv.isEmpty,
      order.seconds > 0, order.diskBytes > 0
    else { throw .invalid }
    if jobs[order.job] != nil { return }
    guard !isFrozen else { throw .owner }
    guard isClosed == true, running.count < Self.mostAtOnce else { throw .conflict }
    if let agent = order.agent, !WorkFile.isPlain(agent) || order.argv[0] != agent {
      throw .invalid
    }
    try place.lay(order.project, agent: order.agent)
    var walls = WorkWalls(place: place, project: order.project, agent: order.agent)
    walls.way = order.way == nil ? nil : way
    var ends: [Int32] = [-1, -1]
    if order.talks {
      guard pipe(&ends) == 0 else { throw .failed }
      for end in ends { _ = fcntl(end, F_SETFD, FD_CLOEXEC) }
      _ = fcntl(ends[1], F_SETNOSIGPIPE, 1)
    }
    defer { if ends[0] >= 0 { close(ends[0]) } }
    var argv = order.argv
    if let agent = order.agent { argv[0] = "\(place.programs)/\(agent)" }
    let pid = WorkSpawn.run(
      argv, in: place.folder(order.project), environment: surroundings(of: order), walls: walls,
      input: order.talks ? ends[0] : nil, output: place.output(order.job))
    guard let pid else {
      if ends[1] >= 0 { close(ends[1]) }
      throw .failed
    }
    var job = Job(order: order, session: pid)
    job.input = ends[1]
    jobs[order.job] = job
    self.order.append(order.job)
    watch()
  }

  func look(_ id: String, from: Int, most: Int) -> WorkSeen {
    guard let job = jobs[id] else { return WorkSeen(state: .gone) }
    var seen = job.seen
    let end = open(place.output(id), O_RDONLY | O_NOFOLLOW_ANY | O_CLOEXEC)
    guard end >= 0 else { return seen }
    defer { close(end) }
    var about = stat()
    guard fstat(end, &about) == 0 else { return seen }
    seen.bytes = Int(about.st_size)
    let count = min(max(0, most), InsideSays.largestPiece)
    guard count > 0, from >= 0, from < seen.bytes else { return seen }
    var piece = [UInt8](repeating: 0, count: count)
    let got = pread(end, &piece, count, off_t(from))
    seen.piece = Data(piece[..<max(0, got)])
    return seen
  }

  /// All of it is gathered first: a program that does not read must not hold up whoever says it.
  func say(_ id: String, _ data: Data, isLast: Bool) throws(DeskFault) {
    guard var job = jobs[id] else { throw .notFound }
    guard job.input >= 0 else { throw .conflict }
    job.said += data
    guard job.said.count <= Self.mostSaid else { throw .tooLarge }
    if isLast {
      let (end, all) = (job.input, job.said)
      (job.input, job.said) = (-1, Data())
      Thread.detachNewThread {
        _ = Wire.send(all, to: end)
        close(end)
      }
    }
    jobs[id] = job
  }

  func end(_ id: String, _ why: WorkEnd) async {
    guard let job = jobs[id], job.seen.state == .running, !job.isEnding else { return }
    jobs[id]?.isEnding = true
    jobs[id]?.cause = jobs[id]?.cause ?? why
    var status: Int32 = 0
    var isOver = false
    for look in 0... {
      let all = WorkProcesses.all(of: uid)
      let mine = members(of: id, in: all)
      if waitpid(job.session, &status, WNOHANG) != 0 { isOver = true }
      if isOver && mine.isEmpty { break }
      // What stands still hears nothing before it goes on.
      if look == 0 {
        WorkProcesses.signal(mine, SIGTERM)
        WorkProcesses.signal(mine, SIGCONT)
      } else if look >= limits.patience {
        WorkProcesses.signal(mine, SIGKILL)
      }
      // Nobody is left who could still be waited for longer than that.
      if look > limits.patience * 3 { break }
      try? await clock.sleep(seconds: 0.05)
    }
    over(id, status)
  }

  func freeze(_ isFrozen: Bool) {
    self.isFrozen = isFrozen
    let all = WorkProcesses.all(of: uid)
    for id in running {
      WorkProcesses.signal(members(of: id, in: all), isFrozen ? SIGSTOP : SIGCONT)
    }
  }

  // MARK: The looks

  private var running: [String] { order.filter { jobs[$0]?.seen.state == .running } }

  private func forget(_ ids: [String]) {
    let ended = Set(ids.filter { jobs[$0]?.seen.state != .running })
    for id in ended { jobs[id] = nil }
    order.removeAll { ended.contains($0) }
    place.dropOutput(of: Array(ended))
  }

  private func watch() {
    guard watching == nil else { return }
    watching = Task { [weak self, clock] in
      while (try? await clock.sleep(seconds: Self.lookEvery)) != nil {
        guard await self?.lookAtAll() == true else { return }
      }
    }
  }

  /// False: nothing runs any more.
  private func lookAtAll() async -> Bool {
    tick += 1
    let isWhole = tick % Self.looks == 0
    let all = WorkProcesses.all(of: uid)
    for id in running {
      guard let job = jobs[id], !job.isEnding else { continue }
      let mine = members(of: id, in: all)
      var status: Int32 = 0
      if waitpid(job.session, &status, WNOHANG) == job.session {
        await ended(id, status, mine)
      } else if isWhole {
        if isFrozen { WorkProcesses.signal(mine, SIGSTOP) } else { jobs[id]?.ran += 1 }
        if let why = await reached(id, mine) { await end(id, why) }
      }
    }
    if isWhole { endNobodys(all) }
    guard running.isEmpty else { return true }
    watching = nil
    return false
  }

  /// Its first process has ended by itself. What it has left behind ends with it, and its name is told.
  private func ended(_ id: String, _ status: Int32, _ left: [WorkProcesses.Found]) async {
    jobs[id]?.isEnding = true
    var rest = left.filter { $0.id.pid != jobs[id]?.session }
    // Whoever is just leaving is no leftover.
    if !rest.isEmpty {
      try? await clock.sleep(seconds: 0.3)
      rest = members(of: id, in: WorkProcesses.all(of: uid))
    }
    let names = Array(Set(rest.map { String($0.name.prefix(WorkSeen.nameLength)) })).sorted()
    jobs[id]?.seen.left = Array(names.prefix(WorkSeen.mostLeft))
    for look in 0..<(limits.patience * 3) where !rest.isEmpty {
      if look == 0 { WorkProcesses.signal(rest, SIGTERM) }
      if look >= limits.patience { WorkProcesses.signal(rest, SIGKILL) }
      try? await clock.sleep(seconds: 0.05)
      rest = members(of: id, in: WorkProcesses.all(of: uid))
    }
    over(id, status)
  }

  private func over(_ id: String, _ status: Int32) {
    guard var job = jobs[id] else { return }
    if job.input >= 0 { close(job.input) }
    (job.input, job.said, job.known) = (-1, Data(), [])
    let signal = status & 0x7F
    job.seen.state = .over
    job.seen.end = job.cause ?? (signal == 0 ? .exit : .signal)
    job.seen.exitCode = job.cause == nil && signal == 0 ? Int(status >> 8 & 0xFF) : nil
    jobs[id] = job
  }

  /// Whatever belonged to a job once does so for good, also when it has left the session.
  private func members(of id: String, in all: [WorkProcesses.Found]) -> [WorkProcesses.Found] {
    guard let job = jobs[id] else { return [] }
    var mine = WorkProcesses.members(of: job.session, known: job.known, in: all)
    // With one job alone there is nobody else to whom such a process could belong.
    if isOwn, running == [id] { mine = all.filter { $0.id.pid != getpid() } }
    jobs[id]?.known = Set(mine.map(\.id))
    return mine
  }

  private func endNobodys(_ all: [WorkProcesses.Found]) {
    guard isOwn, running.count > 1 else { return }
    let known = running.reduce(into: Set<WorkProcess>()) { $0.formUnion(jobs[$1]?.known ?? []) }
    WorkProcesses.signal(
      all.filter { $0.id.pid != getpid() && $0.parent == 1 && !known.contains($0.id) }, SIGKILL)
  }

  private func reached(_ id: String, _ mine: [WorkProcesses.Found]) async -> WorkEnd? {
    guard let job = jobs[id] else { return nil }
    if job.ran >= job.order.seconds { return .time }
    if mine.count > limits.processes { return .processes }
    if WorkProcesses.memory(of: mine) > UInt64(limits.memory) { return .memory }
    if look(id, from: 0, most: 0).bytes > limits.output { return .output }
    if let free = place.free(), free < limits.diskFree { return .disk }
    guard job.ran - job.counted >= limits.countEvery else { return nil }
    jobs[id]?.counted = job.ran
    let (place, project, most) = (place, job.order.project, job.order.diskBytes)
    // A large folder takes a while, and others are heard meanwhile.
    let size = await withCheckedContinuation { done in
      Thread.detachNewThread { done.resume(returning: place.size(of: project, upTo: most)) }
    }
    return size > most ? .disk : nil
  }

  // MARK: What a job finds

  private func surroundings(of order: WorkOrder) -> [String: String] {
    let own = place.folder(order.project)
    let home = "\(own)/home"
    var all = [
      "HOME": home, "TMPDIR": "\(own)/tmp/", "LANG": "en_US.UTF-8", "TERM": "dumb",
      "SHELL": "/bin/bash", "USER": WorkAccount.name, "LOGNAME": WorkAccount.name,
      "PATH": "\(home)/.local/bin:\(place.programs):/usr/bin:/bin:/usr/sbin:/sbin",
      // Nobody is there who could answer a question.
      "GIT_TERMINAL_PROMPT": "0", "CI": "1",
    ]
    if let credential = order.way, let way {
      let who = "\(credential.username):\(credential.password)"
      let at = "http://\(who)@127.0.0.1:\(way)"
      for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"] {
        all[name] = at
        all[name.lowercased()] = at
      }
      for name in ["NO_PROXY", "no_proxy"] { all[name] = "localhost,127.0.0.1,::1" }
      all["NODE_USE_ENV_PROXY"] = "1"
    }
    if order.agent == "codex" { all["CODEX_HOME"] = place.signIn("codex") }
    return all
  }

  /// What must not work is tried by a program in the same walls, and what the account may do by itself, here.
  private func tryWalls(_ port: UInt16) async -> Bool {
    if isOwn, !WorkSpawn.isAlone() { return false }
    let project = "dpr_" + String(repeating: "0", count: 26)
    let outside = "\(place.root)/canary"
    guard (try? place.lay(project)) != nil,
      (try? Data("outside".utf8).write(to: URL(filePath: outside))) != nil
    else { return false }
    let out = place.output("canary")
    defer { unlink(out) }
    let pid = WorkSpawn.run(
      ["/bin/bash", "-c", WorkWalls.canary, "canary", outside, "\(getpid())", "\(port)"],
      in: place.folder(project),
      environment: ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": place.folder(project)],
      walls: WorkWalls(place: place, project: project), input: nil, output: out)
    guard let pid else { return false }
    var status: Int32 = 0
    for _ in 0..<100 {
      if waitpid(pid, &status, WNOHANG) == pid { return status == 0 }
      try? await clock.sleep(seconds: 0.05)
    }
    kill(-pid, SIGKILL)
    waitpid(pid, &status, 0)
    return false
  }
}

/// Starts one program in its walls, with a session of its own and without a terminal.
enum WorkSpawn {
  /// Many open files, and no picture of its memory when it ends badly. It gives way to the desktop.
  private static let enter =
    #"ulimit -c 0; ulimit -n 8192 2> /dev/null; exec /usr/bin/nice -n 10 "$@""#

  static func run(
    _ argv: [String], in folder: String, environment: [String: String], walls: WorkWalls,
    input: Int32?, output: String
  ) -> pid_t? {
    let words =
      ["/bin/sh", "-c", enter, "sh", "/usr/bin/sandbox-exec", "-p", walls.profile] + argv
    guard words.allSatisfy({ !$0.utf8.contains(0) }) else { return nil }
    var (ends, how): (posix_spawn_file_actions_t?, posix_spawnattr_t?) = (nil, nil)
    posix_spawn_file_actions_init(&ends)
    posix_spawnattr_init(&how)
    defer {
      posix_spawn_file_actions_destroy(&ends)
      posix_spawnattr_destroy(&how)
    }
    if let input {
      posix_spawn_file_actions_adddup2(&ends, input, 0)
    } else {
      posix_spawn_file_actions_addopen(&ends, 0, "/dev/null", O_RDONLY, 0)
    }
    posix_spawn_file_actions_addopen(
      &ends, 1, output, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW, 0o600)
    posix_spawn_file_actions_adddup2(&ends, 1, 2)
    posix_spawn_file_actions_addchdir_np(&ends, folder)
    // Our own ignored signals and open ends are not for it.
    var all = sigset_t()
    sigfillset(&all)
    posix_spawnattr_setsigdefault(&how, &all)
    var none = sigset_t()
    sigemptyset(&none)
    posix_spawnattr_setsigmask(&how, &none)
    posix_spawnattr_setflags(
      &how,
      Int16(
        POSIX_SPAWN_SETSID | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF
          | POSIX_SPAWN_SETSIGMASK))
    var arguments = words.map { strdup($0) } + [nil]
    var surroundings = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
    defer { for one in arguments + surroundings { free(one) } }
    var pid: pid_t = 0
    return posix_spawn(&pid, words[0], &ends, &how, &arguments, &surroundings) == 0 ? pid : nil
  }

  /// The first wall: this account is in no group of people or administrators, and no home of a person is open to it.
  static func isAlone() -> Bool {
    var groups = [gid_t](repeating: 0, count: 64)
    let count = getgroups(64, &groups)
    guard count >= 0, !groups.prefix(Int(count)).contains(where: { [0, 20, 80].contains($0) })
    else { return false }
    let homes = (try? FileManager.default.contentsOfDirectory(atPath: "/Users")) ?? []
    return homes.filter { $0 != "Shared" && !$0.hasPrefix(".") }.allSatisfy { home in
      guard let open = opendir("/Users/\(home)/Library") else { return true }
      closedir(open)
      return false
    }
  }
}
