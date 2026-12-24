import Foundation
import Synchronization

/// The program that ends everything, as the menu sees it.
public protocol StopTool: Sendable {
  /// Returns once it knows the records, or has ended.
  func noted() async
  /// The daemon had its chance to end by itself.
  func goOn()
  /// True when it saw that everything had ended.
  func verdict() async -> Bool
}

/// `xinu-stop`, started by the menu. It writes one line when it knows the records, and waits for the end of its input.
public final class StopProcess: StopTool {
  /// Tells it that the app has started it.
  public static let argument = "--from-menu"

  private struct Now {
    var isNoted = false
    var code: Int32?
    var forNote: [CheckedContinuation<Void, Never>] = []
    var forEnd: [CheckedContinuation<Void, Never>] = []

    /// Those whose wait is over.
    mutating func ready() -> [CheckedContinuation<Void, Never>] {
      var ready: [CheckedContinuation<Void, Never>] = []
      if isNoted || code != nil { swap(&ready, &forNote) }
      if code != nil {
        ready += forEnd
        forEnd = []
      }
      return ready
    }
  }
  private let state = Mutex(Now())
  private let input = Pipe()

  public init(_ program: URL, _ arguments: [String] = [argument]) throws {
    let process = Process()
    let output = Pipe()
    process.executableURL = program
    process.arguments = arguments
    process.standardInput = input
    process.standardOutput = output
    // The write to a tool that is gone must not end the app.
    _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
    output.fileHandleForReading.readabilityHandler = { [weak self] file in
      if file.availableData.isEmpty {
        file.readabilityHandler = nil
      } else {
        self?.tell { $0.isNoted = true }
      }
    }
    process.terminationHandler = { [weak self] process in
      let code = process.terminationReason == .exit ? process.terminationStatus : -1
      self?.tell { $0.code = code }
    }
    try process.run()
  }

  private func tell(_ change: (inout Now) -> Void) {
    let ready = state.withLock { state in
      change(&state)
      return state.ready()
    }
    for one in ready { one.resume() }
  }

  public func noted() async {
    await withCheckedContinuation { one in tell { $0.forNote.append(one) } }
  }
  public func goOn() { try? input.fileHandleForWriting.close() }
  public func verdict() async -> Bool {
    await withCheckedContinuation { one in tell { $0.forEnd.append(one) } }
    return state.withLock { $0.code == 0 }
  }
}
