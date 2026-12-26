import Darwin
import DocsAsk
import Foundation
import HelperCore
import XinuProtocol

/// The namespace `docs` (L50): one step of a job on files, in a process of its own. It takes and gives files in the folder
/// of that job, which the daemon has made, and in no other. It needs no right of macOS, so it has no switch.
public actor DocsDesk: NamespaceHandling {
  /// How long the end of a step is known.
  static let kept: TimeInterval = 24 * 3600
  /// A job may last 15 minutes in all. The daemon ends it earlier; this is for a daemon that is gone.
  static let patience: TimeInterval = 900

  private struct Step {
    let name: String
    let out: URL
    let run: any DocsRunning
    var end: DocsStatus?
    var endedAt: Date?
  }

  private let jobs: URL
  private let tools: any DocsTools
  private let clock: any HostClock
  /// The newest step of each job.
  private var steps: [String: Step] = [:]

  public init(data: URL, tool: String, clock: any HostClock) {
    self.init(data: data, tools: DocsTool(path: tool), clock: clock)
  }
  init(data: URL, tools: any DocsTools, clock: any HostClock) {
    jobs = data.appending(path: "work/file-jobs", directoryHint: .isDirectory)
    self.tools = tools
    self.clock = clock
  }

  public func handle(_ method: HelperMethod, _ params: JSONValue) async throws -> JSONValue {
    switch method {
    case .docsStart:
      let ask = try fromJSON(DocsStartParams.self, params)
      return try jsonValue(DocsStarted(started: try start(ask)))
    case .docsStatus:
      let id = try fromJSON(DocsJobParams.self, params).jobId
      return try jsonValue(status(id))
    case .docsCancel:
      let id = try fromJSON(DocsJobParams.self, params).jobId
      return try jsonValue(DocsCancelled(ended: await cancel(id)))
    default: throw HelperFailure(.unsupported, "\(method.rawValue) is not in this build")
    }
  }

  /// False while another step runs: one file at a time is work enough for the Mac.
  private func start(_ ask: DocsStartParams) throws -> Bool {
    let now = clock.now()
    steps = steps.filter { $0.value.endedAt.map { now.timeIntervalSince($0) < Self.kept } ?? true }
    guard !steps.values.contains(where: { $0.end == nil }) else { return false }
    guard !ask.files.isEmpty, !ask.files.contains(ask.step),
      (ask.pages ?? []).allSatisfy({ ask.files.indices.contains($0.file) })
    else { throw HelperFailure(.invalidArgument, "the step names a file that it was not given") }
    // The schema has checked both names, so neither leads out of the folder.
    let id = ask.jobId
    guard let job = real(jobs.appending(path: id)), job.hasSuffix("/work/file-jobs/\(id)") else {
      throw HelperFailure(.notFound, "there is no folder of this job")
    }
    let out = "\(job)/\(ask.step)"
    guard mkdir(out, 0o700) == 0 else {
      throw errno == EEXIST
        ? HelperFailure(.conflict, "this step was done already")
        : HelperFailure(.toolFailed, "the step has no place for its files (\(errno))")
    }
    let run = try tools.start(ask, job: job, out: out)
    steps[id] = Step(name: ask.step, out: URL(filePath: out), run: run)
    Task { await self.ended(id, ask.step, await run.ended()) }
    return true
  }

  private func ended(_ id: String, _ step: String, _ status: Int32?) {
    guard let one = steps[id], one.name == step, one.end == nil else { return }
    steps[id]?.end = said(one, status.flatMap(DocsEnd.init(rawValue:)))
    steps[id]?.endedAt = clock.now()
  }

  private func status(_ id: String) -> DocsStatus {
    guard let step = steps[id] else { return DocsStatus(state: .gone, done: 0) }
    return step.end ?? DocsStatus(step: step.name, state: .running, done: count(step))
  }

  /// Answers when the process has ended, so that nothing is written into the folder any more.
  private func cancel(_ id: String) async -> Bool {
    guard let step = steps[id] else { return true }
    step.run.stop()
    _ = await step.run.ended()
    if steps[id]?.name == step.name { steps[id] = nil }
    return true
  }

  private func count(_ step: Step) -> Int {
    var facts = stat()
    let path = step.out.appending(path: docsCount).path(percentEncoded: false)
    return lstat(path, &facts) == 0 ? Int(facts.st_size) : 0
  }

  private func said(_ step: Step, _ end: DocsEnd?) -> DocsStatus {
    if end == .done { return DocsStatus(step: step.name, state: .done, done: count(step)) }
    let (code, message): (ErrorCode, String) =
      switch end {
      case .notAFile: (.invalidFile, "the Mac cannot open this file")
      case .password: (.invalidFile, "the file asks for a password")
      case .noSuchPage: (.invalidArgument, "the file has no such page")
      case .tooLarge: (.tooLarge, "a page is too large to be drawn")
      case .language: (.invalidArgument, "this Mac cannot read one of these languages")
      case .notPrinted: (.toolFailed, "the page was not printed")
      case .diskFull: (.diskLow, "the disk of the Mac is full")
      case .done, .broken, .usage, nil:
        (.toolFailed, "the file broke the program that opened it, or took too long")
      }
    return DocsStatus(
      step: step.name, state: .failed, done: count(step), code: code, message: message)
  }
}

/// The path without any link on its way, as the sandbox compares it. Nil when nothing is there.
func real(_ url: URL) -> String? {
  guard let path = realpath(url.path(percentEncoded: false), nil) else { return nil }
  defer { free(path) }
  return String(cString: path)
}
