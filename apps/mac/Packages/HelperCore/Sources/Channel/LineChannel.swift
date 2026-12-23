import Foundation
import Synchronization

/// One line of text at a time over a connected socket. It owns the descriptor.
public final class LineChannel: Sendable {
  /// Bytes in one line, in both directions.
  public static let maxLine = 4 * 1024 * 1024

  public enum End: Sendable, Equatable { case exit, rejected, version }

  /// The lines as they come, without their ends. It finishes when the channel ends.
  public let lines: AsyncStream<Data>

  private let descriptor: Int32
  private let end = Mutex<End?>(nil)
  private let writer = DispatchQueue(label: "xinu.channel.write")

  public init(descriptor: Int32) {
    self.descriptor = descriptor
    var on: Int32 = 1
    setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    let (lines, sink) = AsyncStream.makeStream(of: Data.self)
    self.lines = lines
    Thread.detachNewThread { [self] in
      read(into: sink)
      close(.exit)
      sink.finish()
      // Nothing uses the number any more once the last write has gone.
      writer.sync { _ = Darwin.close(descriptor) }
    }
  }

  /// Why the channel ended; nil while it is open.
  public var ended: End? { end.withLock { $0 } }

  public func close(_ why: End) {
    let first = end.withLock { value in
      defer { value = value ?? why }
      return value == nil
    }
    if first { shutdown(descriptor, SHUT_RDWR) }
  }

  /// Ends the channel once everything that was sent before has gone out.
  public func closeAfterWrites(_ why: End) { writer.async { self.close(why) } }

  public func send(_ line: Data) {
    writer.async { [self] in
      guard ended == nil else { return }
      var rest = line
      rest.append(10)
      while !rest.isEmpty {
        let sent = rest.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
        if sent < 0 && errno == EINTR { continue }
        guard sent > 0 else { return close(.exit) }
        rest.removeFirst(sent)
      }
    }
  }

  private func read(into sink: AsyncStream<Data>.Continuation) {
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    var line = Data()
    while ended == nil {
      let count = Darwin.read(descriptor, &chunk, chunk.count)
      if count < 0 && errno == EINTR { continue }
      guard count > 0 else { return }
      var rest = chunk[..<count]
      while let next = rest.firstIndex(of: 10) {
        line.append(contentsOf: rest[..<next])
        guard line.count <= Self.maxLine else { return close(.rejected) }
        sink.yield(line)
        line = Data()
        rest = rest[(next + 1)...]
      }
      line.append(contentsOf: rest)
      guard line.count <= Self.maxLine else { return close(.rejected) }
    }
  }
}
