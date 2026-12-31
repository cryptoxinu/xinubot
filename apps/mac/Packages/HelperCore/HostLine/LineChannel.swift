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
  /// The system refuses the option where the other side has already gone. A write there would end this whole program.
  private let isQuiet: Bool
  private let longest: Int
  private let end = Mutex<End?>(nil)
  private let queued = Mutex(0)
  private let writer = DispatchQueue(label: "xinu.channel.write")

  /// `longest`: of a line that comes in. Less for a side that is not ours, so that it cannot fill the memory here.
  public init(descriptor: Int32, longest: Int = maxLine) {
    self.descriptor = descriptor
    self.longest = longest
    var on: Int32 = 1
    isQuiet =
      setsockopt(descriptor, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
      == 0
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

  public func send(_ line: Data) { send(line, passing: nil) }

  /// The descriptor travels with the first byte, in order with every other line on this socket.
  public func send(_ line: Data, passing file: FileHandle?) {
    let isTooMuch = queued.withLock { bytes in
      bytes += line.count
      return bytes > Self.maxQueued
    }
    if isTooMuch { close(.rejected) }
    writer.async { [self] in
      defer { queued.withLock { $0 -= line.count } }
      guard ended == nil else { return }
      guard isQuiet else { return close(.exit) }
      var rest = line
      rest.append(10)
      var first = true
      while !rest.isEmpty {
        let sent: Int
        if first, let file {
          sent = pass(file, with: rest)
        } else {
          sent = rest.withUnsafeBytes { Darwin.write(descriptor, $0.baseAddress, $0.count) }
        }
        if sent < 0 && errno == EINTR { continue }
        guard sent > 0 else { return close(.exit) }
        first = false
        rest.removeFirst(sent)
      }
    }
  }

  private func pass(_ file: FileHandle, with bytes: Data) -> Int {
    // Darwin aligns both the header and each descriptor to four bytes (CMSG_SPACE).
    let offset = MemoryLayout<cmsghdr>.stride
    let size = offset + MemoryLayout<Int32>.stride
    return withUnsafeTemporaryAllocation(
      byteCount: size, alignment: MemoryLayout<cmsghdr>.alignment
    ) { control in
      let header = cmsghdr(cmsg_len: socklen_t(size), cmsg_level: SOL_SOCKET, cmsg_type: SCM_RIGHTS)
      control.storeBytes(of: header, as: cmsghdr.self)
      control.storeBytes(of: file.fileDescriptor, toByteOffset: offset, as: Int32.self)
      return bytes.withUnsafeBytes { buffer in
        var vector = iovec(
          iov_base: UnsafeMutableRawPointer(mutating: buffer.baseAddress), iov_len: buffer.count)
        return withUnsafeMutablePointer(to: &vector) { pointer in
          var message = msghdr()
          message.msg_iov = pointer
          message.msg_iovlen = 1
          message.msg_control = control.baseAddress
          message.msg_controllen = socklen_t(size)
          return Darwin.sendmsg(descriptor, &message, 0)
        }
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
