import Foundation

public struct CommandResult: Sendable, Equatable {
  public let status: Int32
  /// Both streams, as some tools print their answer to the second one.
  public let output: String
  public init(status: Int32, output: String) {
    self.status = status
    self.output = output
  }
}

/// Runs a system tool. The path is absolute; nothing is searched for.
public protocol CommandRunner: Sendable {
  /// Nil when it could not be started, took too long, wrote too much or was ended by a signal: nobody knows its answer.
  func run(_ path: String, _ arguments: [String]) async -> CommandResult?
}

public struct SystemCommands: CommandRunner {
  private let patience: Double
  private let grace: Double

  /// After `patience` the answer is nil, and the tool is ended: with a request first, by force after `grace`.
  public init(patience: Double = 10, grace: Double = 2) {
    self.patience = patience
    self.grace = grace
  }

  public func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    guard path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else {
      return nil
    }
    let command = RunningCommand(path, arguments, grace: grace)
    return await withTaskCancellationHandler {
      await command.result(patience: patience)
    } onCancel: {
      command.giveUp()
    }
  }
}

/// One tool from its start to its end. Everything happens on its queue, so no other thread ever waits for it.
private final class RunningCommand: @unchecked Sendable {
  private static let largest = 4 * 1024 * 1024
  private let queue = DispatchQueue(label: "xinu.command")
  private let process = Process()
  private let pipe = Pipe()
  private let grace: Double
  // Used on the queue only.
  private var output = Data()
  private var source: (any DispatchSourceRead)?
  private var waiting: CheckedContinuation<CommandResult?, Never>?
  private var isOver = false

  init(_ path: String, _ arguments: [String], grace: Double) {
    self.grace = grace
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C"]
    process.currentDirectoryURL = URL(filePath: "/")
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = pipe
    process.standardError = pipe
  }

  func result(patience: Double) async -> CommandResult? {
    await withCheckedContinuation { one in
      queue.async {
        guard !self.isOver else { return one.resume(returning: nil) }
        self.waiting = one
        self.start()
        self.queue.asyncAfter(deadline: .now() + patience) { self.abandon() }
      }
    }
  }

  func giveUp() { queue.async { self.abandon() } }

  private func start() {
    process.terminationHandler = { _ in self.queue.async { self.ended() } }
    guard (try? process.run()) != nil else { return answer(nil) }
    let file = pipe.fileHandleForReading.fileDescriptor
    _ = fcntl(file, F_SETFL, O_NONBLOCK)
    let source = DispatchSource.makeReadSource(fileDescriptor: file, queue: queue)
    source.setEventHandler { if !self.drain() { self.stopReading() } }
    // The descriptor stays open until the source is done with it.
    source.setCancelHandler { try? self.pipe.fileHandleForReading.close() }
    self.source = source
    source.activate()
  }

  private func ended() {
    guard !isOver else { return }
    _ = drain()
    guard !isOver else { return }
    let isExit = process.terminationReason == .exit
    answer(
      isExit
        ? CommandResult(
          status: process.terminationStatus, output: String(decoding: output, as: UTF8.self)) : nil)
  }

  /// The answer is settled now, whatever the tool still does.
  private func abandon() {
    guard !isOver else { return }
    answer(nil)
    guard process.isRunning else { return }
    process.terminate()
    queue.asyncAfter(deadline: .now() + grace) {
      if self.process.isRunning { kill(self.process.processIdentifier, SIGKILL) }
    }
  }

  private func answer(_ result: CommandResult?) {
    isOver = true
    stopReading()
    waiting?.resume(returning: result)
    waiting = nil
  }

  private func stopReading() {
    source?.cancel()
    source = nil
  }

  /// False at the end of the pipe.
  private func drain() -> Bool {
    guard source != nil else { return false }
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    while true {
      let count = read(pipe.fileHandleForReading.fileDescriptor, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      if count < 0 { return errno == EAGAIN }
      if count == 0 { return false }
      output += chunk[..<count]
      if output.count > Self.largest {
        abandon()
        return false
      }
    }
  }
}
