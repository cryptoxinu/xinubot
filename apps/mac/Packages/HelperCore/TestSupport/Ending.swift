import Foundation

extension Process {
  /// Ends when the process has ended, for as many as wait for it one after the other. Taken before the process runs.
  /// `waitUntilExit` holds a thread of the tests, and after an `await` that can be another one than the process began on.
  public func ending() -> AsyncStream<Void> {
    let (stream, sink) = AsyncStream.makeStream(of: Void.self)
    terminationHandler = { _ in sink.finish() }
    return stream
  }
}
