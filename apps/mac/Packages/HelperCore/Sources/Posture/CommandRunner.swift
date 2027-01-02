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
  /// `input` goes to its standard input, as every program of the account can read the arguments of another one.
  func run(_ path: String, _ arguments: [String], input: Data) async -> CommandResult?
}

extension CommandRunner {
  /// A runner that gives nothing in cannot run a tool that waits for something.
  public func run(_ path: String, _ arguments: [String], input: Data) async -> CommandResult? {
    nil
  }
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
    await run(path, arguments, giving: nil)
  }

  public func run(_ path: String, _ arguments: [String], input: Data) async -> CommandResult? {
    await run(path, arguments, giving: input)
  }

  private func run(
    _ path: String, _ arguments: [String], giving input: Data?
  ) async -> CommandResult? {
    guard path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else {
      return nil
    }
    let command = RunningCommand(path, arguments, grace: grace, input: input.map(MediaInput.data))
    return await withTaskCancellationHandler {
      await command.result(patience: patience).map {
        CommandResult(status: $0.status, output: String(decoding: $0.output, as: UTF8.self))
      }
    } onCancel: {
      command.giveUp()
    }
  }
}

/// One tool from its start to its end. Everything happens on its queue, so no other thread ever waits for it.
final class RunningCommand: @unchecked Sendable {
  typealias Ended = (status: Int32, output: Data)
  private let largest: Int
  private let queue = DispatchQueue(label: "xinu.command")
  private let process = Process()
  private let pipe = Pipe()
  private let grace: Double
  // Used on the queue only.
  private var output = Data()
  private var source: (any DispatchSourceRead)?
  private var waiting: CheckedContinuation<Ended?, Never>?
  private var isOver = false

  /// Bytes that are given go in while the tool works, so neither waits for the other.
  private var given: Data?

  /// `mergesErrors`: what it writes as errors is a part of the output; otherwise nobody reads it.
  init(
    _ path: String, _ arguments: [String], grace: Double, input: MediaInput? = nil,
    largest: Int = 4 * 1024 * 1024, mergesErrors: Bool = true
  ) {
    self.grace = grace
    self.largest = largest
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C"]
    process.currentDirectoryURL = URL(filePath: "/")
    switch input {
    case nil: process.standardInput = FileHandle.nullDevice
    case .file(let file): process.standardInput = file
    case .data(let bytes):
      process.standardInput = Pipe()
      given = bytes
    }
    process.standardOutput = pipe
    process.standardError = mergesErrors ? pipe : FileHandle.nullDevice
  }

  func result(patience: Double) async -> Ended? {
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
    if let given, let end = (process.standardInput as? Pipe)?.fileHandleForWriting {
      self.given = nil
      // A tool that ends early is no reason for this app to end.
      _ = fcntl(end.fileDescriptor, F_SETNOSIGPIPE, 1)
      Thread.detachNewThread {
        try? end.write(contentsOf: given)
        try? end.close()
      }
    }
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
    answer(isExit ? (process.terminationStatus, output) : nil)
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

  private func answer(_ result: Ended?) {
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
      if output.count > largest {
        abandon()
        return false
      }
    }
  }
}
