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

/// Runs a system tool that only reads. The path is absolute; nothing is searched for.
public protocol CommandRunner: Sendable {
  /// Nil when it could not be started or took too long.
  func run(_ path: String, _ arguments: [String]) async -> CommandResult?
}

public struct SystemCommands: CommandRunner {
  static let patience: Double = 10
  public init() {}

  public func run(_ path: String, _ arguments: [String]) async -> CommandResult? {
    guard path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else {
      return nil
    }
    return await withCheckedContinuation { done in
      DispatchQueue.global().async { done.resume(returning: Self.finish(path, arguments)) }
    }
  }

  private static func finish(_ path: String, _ arguments: [String]) -> CommandResult? {
    let process = Process()
    let pipe = Pipe()
    process.executableURL = URL(filePath: path)
    process.arguments = arguments
    process.environment = ["PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "LANG": "C"]
    process.currentDirectoryURL = URL(filePath: "/")
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = pipe
    process.standardError = pipe
    guard (try? process.run()) != nil else { return nil }
    let limit = DispatchWorkItem { process.terminate() }
    DispatchQueue.global().asyncAfter(deadline: .now() + patience, execute: limit)
    let data = (try? pipe.fileHandleForReading.readToEnd()) ?? Data()
    process.waitUntilExit()
    limit.cancel()
    guard process.terminationReason == .exit else { return nil }
    return CommandResult(
      status: process.terminationStatus, output: String(decoding: data, as: UTF8.self))
  }
}
