import Darwin
import Foundation
import HelperCore
import XinuProtocol

protocol DocsTools: Sendable {
  /// `job` and `out`: real paths of the folder of the job, and of the one in it that gets what is made.
  func start(_ ask: DocsStartParams, job: String, out: String) throws -> any DocsRunning
}
protocol DocsRunning: Sendable {
  /// Its status. Nil when it was ended from outside.
  func ended() async -> Int32?
  func stop()
}

/// Runs `xinu-docs`, one process for one step.
struct DocsTool: DocsTools {
  let path: String
  var patience: TimeInterval = DocsDesk.patience

  func start(_ ask: DocsStartParams, job: String, out: String) throws -> any DocsRunning {
    guard let tool = real(URL(filePath: path)) else {
      throw HelperFailure(.toolFailed, "a part of Xinu Host is missing")
    }
    let given = String(decoding: try JSONEncoder().encode(ask), as: UTF8.self)
    let isFromOutside = ask.op == .render || ask.op == .read || ask.op == .rebuild
    return try DocsRun(
      "/usr/bin/sandbox-exec",
      ["-p", isFromOutside ? Self.closed : Self.withoutNetwork]
        + ["-D", "TOOL=\(tool)", "-D", "JOB=\(job)", "-D", "OUT=\(out)"]
        + ["-D", "HOME=\(real(.homeDirectory) ?? "/var/empty")", tool, given, job, out],
      patience: patience)
  }

  /// For whoever opens a file from outside: the program, the frameworks of the system, the folder of the job to read and
  /// that of the step to write. `(deny default)` says nothing of `process-info`, hence its two lines (R-534). A link in the
  /// new folder could lead the daemon to a file of the owner, so none is made.
  static let closed = """
    (version 1)
    (deny default)
    (allow process-exec (literal (param "TOOL")))
    (allow file-read* (literal (param "TOOL")) (subpath (param "JOB")))
    (allow file-read-metadata (path-ancestors (param "TOOL")) (path-ancestors (param "JOB")))
    (allow file-read*
      (subpath "/System") (subpath "/usr/lib") (subpath "/usr/share") (subpath "/Library/Apple")
      (subpath "/Library/Fonts")
      (literal "/") (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom"))
    (allow file-write* (subpath (param "OUT")))
    (deny file-write-create (vnode-type SYMLINK))
    (deny file-link)
    (allow file-write-data (literal "/dev/null"))
    (allow sysctl-read)
    (deny sysctl-read (sysctl-name-prefix "kern.proc"))
    (deny process-info*)
    (allow process-info* (target same-sandbox))
    """

  /// For a page that Xinu Bot has written and for a picture that the closed worker has drawn. What reads and prints them
  /// needs services of the system, so it keeps those, and gets no network, no other program and no file of the owner.
  static let withoutNetwork = """
    (version 1)
    (allow default)
    (deny network*)
    (deny process-exec*)
    (allow process-exec (literal (param "TOOL")))
    (deny file-write*)
    (allow file-write* (subpath (param "OUT")) (literal "/dev/null"))
    (deny file-write-create (vnode-type SYMLINK))
    (deny file-link)
    (deny file-read* (subpath (param "HOME")) (subpath "/Volumes"))
    (allow file-read-metadata (path-ancestors (param "TOOL")) (path-ancestors (param "JOB")))
    (allow file-read* (literal (param "TOOL")) (subpath (param "JOB")))
    (deny sysctl-read (sysctl-name-prefix "kern.proc"))
    (deny process-info*)
    (allow process-info* (target same-sandbox))
    """
}

/// One process from its start to its end. It holds nothing worth keeping, so it is ended by force.
final class DocsRun: DocsRunning, @unchecked Sendable {
  private let process = Process()
  private let end: Task<Int32?, Never>

  init(_ path: String, _ arguments: [String], patience: TimeInterval) throws {
    let (ends, over) = AsyncStream<Int32>.makeStream()
    end = Task {
      for await status in ends { return status }
      return nil
    }
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.environment = [
      "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory(),
      "HOME": URL.homeDirectory.path(percentEncoded: false),
    ]
    process.currentDirectoryURL = URL(filePath: "/")
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    process.terminationHandler = {
      if $0.terminationReason == .exit { over.yield($0.terminationStatus) }
      over.finish()
    }
    do { try process.run() } catch {
      over.finish()
      throw HelperFailure(.toolFailed, "the program for files did not start")
    }
    DispatchQueue.global().asyncAfter(deadline: .now() + patience) { [weak self] in self?.stop() }
  }

  func ended() async -> Int32? { await end.value }
  func stop() {
    if process.isRunning { kill(process.processIdentifier, SIGKILL) }
  }
}
