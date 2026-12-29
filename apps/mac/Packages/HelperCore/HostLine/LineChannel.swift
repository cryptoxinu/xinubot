import Foundation
import Synchronization

/// One line of text at a time over a connected socket. It owns the descriptor.
public final class LineChannel: Sendable {
  /// Bytes in one line, in both directions.
  public static let maxLine = 4 * 1024 * 1024
  /// How much may wait to go out, and how many lines may wait to be taken. Beyond that the other side does not keep up.
  static let maxQueued = 4 * maxLine
  static let maxLines = 1024

  public enum End: Sendable, Equatable { case exit, rejected, version }

  /// The lines as they come, without their ends. It finishes when the channel ends.
  public let lines: AsyncStream<Data>

  private let descriptor: Int32
  private let longest: Int
  private let end = Mutex<End?>(nil)
  private let queued = Mutex(0)
  private let writer = DispatchQueue(label: "xinu.channel.write")

  /// `longest`: of a line that comes in. Less for a side that is not ours, so that it cannot fill the memory here.
  public init(descriptor: Int32, longest: Int = maxLine) {
    self.descriptor = descriptor
    self.longest = longest
    var on: Int32 = 1
    setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
    let (lines, sink) = AsyncStream.makeStream(
      of: Data.self, bufferingPolicy: .bufferingOldest(Self.maxLines))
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

  /// The reader can still receive a final count after the peer sees the end of input.
  public func finishSending() {
    writer.async { [self] in
      guard ended == nil else { return }
      shutdown(descriptor, SHUT_WR)
    }
  }

  /// Ends the channel once everything that was sent before has gone out.
  public func closeAfterWrites(_ why: End) { writer.async { self.close(why) } }

  public func send(_ line: Data) {
    let isTooMuch = queued.withLock { bytes in
      bytes += line.count
      return bytes > Self.maxQueued
    }
    if isTooMuch { close(.rejected) }
    writer.async { [self] in
      defer { queued.withLock { $0 -= line.count } }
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
        guard line.count <= longest else { return close(.rejected) }
        if case .dropped = sink.yield(line) { return close(.rejected) }
        line = Data()
        rest = rest[(next + 1)...]
      }
      line.append(contentsOf: rest)
      guard line.count <= longest else { return close(.rejected) }
    }
  }
}
