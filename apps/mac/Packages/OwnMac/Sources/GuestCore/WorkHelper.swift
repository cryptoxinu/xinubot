import Darwin
import Foundation
import HostLine
import MacCore
import Synchronization

/// Our helper in the account for work (L60, rule 36). It is the same program as the one of root and a process of its own, and
/// acts for nobody else. The host alone speaks with it, over the link.
public final class WorkHelper: Sendable {
  /// On the loopback of the guest: the way out of a job, which brings its own credential.
  static let proxyPort: UInt16 = 3131

  private let place: WorkPlace
  private let jobs: WorkJobs
  private let value = Mutex<String?>(nil)
  private let other: UInt16

  /// `other`: a port of the guest that no job may reach, for the walls to be tried on.
  init(place: WorkPlace, jobs: WorkJobs, other: UInt16 = GuestHelper.proxyPort) {
    self.place = place
    self.jobs = jobs
    self.other = other
  }

  /// The end of a connection proves nothing by itself: the host reads this first, and writes nothing before.
  func shows(_ value: String) async {
    let isNew = self.value.withLock { old in
      defer { old = value }
      return old != value
    }
    if isNew { await jobs.awakened() }
  }

  func serve(_ end: Int32) async {
    let channel = LineChannel(descriptor: end, longest: InsideSays.longest)
    defer { channel.close(.exit) }
    guard let value = value.withLock({ $0 }),
      let hello = try? JSONEncoder().encode(InsideHello(desk: value))
    else { return }
    channel.send(hello)
    var file: WorkFile?
    for await line in channel.lines {
      guard let ask = try? JSONDecoder().decode(InsideAsk.self, from: line) else { return }
      let says: InsideSays
      do throws(DeskFault) { says = try await answer(ask, &file) } catch { says = .refused(error) }
      guard let answer = try? JSONEncoder().encode(says) else { return }
      channel.send(answer)
    }
  }

  private func answer(_ ask: InsideAsk, _ file: inout WorkFile?) async throws(DeskFault)
    -> InsideSays
  {
    switch ask {
    case .next:
      guard let open = file else { throw .conflict }
      let (data, isLast) = try open.next()
      if isLast { file = nil }
      return .piece(data, isLast: isLast)
    case .piece(let data, let isLast):
      guard let open = file else { throw .conflict }
      if isLast { file = nil }
      try open.add(data, isLast: isLast)
      return .done
    case .work(let ask): return try await work(ask, &file)
    default: throw .unsupported
    }
  }

  private func work(_ ask: WorkAsk, _ file: inout WorkFile?) async throws(DeskFault) -> InsideSays {
    switch ask {
    case .begin(let named, let projects):
      return .work(await jobs.begin(named, projects, other: other))
    case .start(let order): try await jobs.start(order)
    case .look(let job, let from, let most):
      return .work(.seen(await jobs.look(job, from: from, most: most)))
    case .say(let job, let data, let isLast): try await jobs.say(job, data, isLast: isLast)
    case .end(let job):
      await jobs.end(job, .stopped)
      guard await jobs.look(job, from: 0, most: 0).state != .running else { throw .conflict }
    case .freeze(let isFrozen):
      guard await jobs.freeze(isFrozen) else { throw .failed }
    case .files(let project):
      guard WorkId.isProject(project) else { throw .invalid }
      return .files(try place.files(of: project))
    case .open(let project, let name):
      guard WorkId.isProject(project) else { throw .invalid }
      file = try place.reading(project, name)
    case .lay(let project, let name, let bytes, let sha256, let isProgram):
      guard WorkId.isProject(project) else { throw .invalid }
      file = try place.laying(project, name, bytes: bytes, sha256: sha256, isProgram: isProgram)
    }
    return .done
  }

  /// The second copy of our program, started by the first one as root. It never returns.
  public static func run() async -> Never {
    guard let account = WorkAccount.found(), account.enter() else { exit(3) }
    // What an earlier one has left belongs to nobody any more. This reaches every process of this account but its own.
    kill(-1, SIGKILL)
    let passage = Passage { HostLink.call(LinkPort.relayWork) }
    let way = passage.stand(at: proxyPort)
    let place = WorkPlace(root: WorkAccount.home)
    let jobs = WorkJobs(place: place, clock: SystemClock(), isOwn: true, way: way)
    let helper = WorkHelper(place: place, jobs: jobs)
    Thread.detachNewThread {
      HostLink.listen(on: LinkPort.work) { end in Task { await helper.serve(end) } }
      exit(1)
    }
    // Root says which value counts now, a line each, and gets it back once it counts. Without root it is of no use.
    while let value = readLine() {
      guard DeskValue.isOne(value) else { continue }
      await helper.shows(value)
      guard Wire.send(Data("\(value)\n".utf8), to: STDOUT_FILENO) else { break }
    }
    exit(0)
  }
}

/// What root's helper has of the one in the account for work.
public protocol WorkDoor: Sendable {
  /// It is to show this from now on.
  func show(_ value: String)
  /// What it shows. Nil: nobody serves that port.
  var shown: String? { get }
}

/// Starts it, and starts it again when it ends.
public final class WorkProgram: WorkDoor {
  static let again: Double = 5
  private struct State {
    var wanted: String?
    var shown: String?
    var input: FileHandle?
  }
  private let state = Mutex(State())
  private let program: String

  public init(program: String) { self.program = program }

  public var shown: String? { state.withLock { $0.shown } }

  public func show(_ value: String) {
    let (first, input) = state.withLock { state in
      let first = state.wanted == nil
      state.wanted = value
      if state.shown != value { state.shown = nil }
      return (first, state.input)
    }
    if first { Thread.detachNewThread { [self] in stand() } }
    if let input { _ = Wire.send(Data("\(value)\n".utf8), to: input.fileDescriptor) }
  }

  /// It blocks the thread it runs on, for as long as the guest is on.
  private func stand() {
    while true {
      if WorkAccount.made() != nil { once() }
      Thread.sleep(forTimeInterval: Self.again)
    }
  }

  private func once() {
    let (child, input, output) = (Process(), Pipe(), Pipe())
    child.executableURL = URL(filePath: program)
    child.arguments = ["work"]
    child.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": WorkAccount.home]
    child.currentDirectoryURL = URL(filePath: "/")
    child.standardInput = input
    child.standardOutput = output
    child.standardError = FileHandle.nullDevice
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    guard (try? child.run()) != nil else { return }
    let wanted = state.withLock { state in
      state.input = input.fileHandleForWriting
      return state.wanted
    }
    if let wanted { show(wanted) }
    var line = Data()
    while let byte = try? output.fileHandleForReading.read(upToCount: 1), !byte.isEmpty {
      guard byte[byte.startIndex] == 10 else {
        line += byte
        if line.count > GuestWord.longest { break }
        continue
      }
      let said = String(decoding: line, as: UTF8.self)
      line = Data()
      state.withLock { if $0.wanted == said { $0.shown = said } }
    }
    state.withLock { ($0.input, $0.shown) = (nil, nil) }
    child.terminate()
    child.waitUntilExit()
  }
}
