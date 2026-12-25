import Foundation
import Synchronization

/// What the daemon writes about itself, in `logs/` of the data folder: one file and the one before it.
/// A new one begins every three days too, so that the daemon can delete the old one before its first line is older than
/// a week.
public final class DaemonLog: Sendable {
  private struct Open {
    var handle: FileHandle?
    var size = 0
    var begun = Date.distantPast
  }
  private let file: URL
  private let largest: Int
  private let now: @Sendable () -> Date
  private let state = Mutex(Open())

  private static let longest: TimeInterval = 3 * 24 * 60 * 60

  public init(
    folder: URL, largest: Int = 10 * 1024 * 1024, now: @escaping @Sendable () -> Date = { Date() }
  ) {
    file = folder.appending(path: "daemon.log")
    self.largest = largest
    self.now = now
  }

  /// A line that cannot be kept is lost; the daemon goes on.
  public func write(_ data: Data) {
    state.withLock { state in
      if state.handle == nil || state.size + data.count > largest || isOld(state.begun) {
        open(&state)
      }
      guard let handle = state.handle, (try? handle.write(contentsOf: data)) != nil else { return }
      state.size += data.count
    }
  }

  private func isOld(_ begun: Date) -> Bool { now().timeIntervalSince(begun) > Self.longest }

  private func open(_ state: inout Open) {
    let manager = FileManager.default
    let path = file.path(percentEncoded: false)
    try? state.handle?.close()
    state.handle = nil
    try? manager.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    let there = try? manager.attributesOfItem(atPath: path)
    let size = there?[.size] as? Int ?? 0
    var begun = there?[.creationDate] as? Date ?? now()
    if size >= largest || state.size > 0 || isOld(begun) {
      let old = file.deletingPathExtension().appendingPathExtension("1.log")
      try? manager.removeItem(at: old)
      try? manager.moveItem(at: file, to: old)
      begun = now()
    }
    let descriptor = Darwin.open(
      path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else { return }
    state.handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    state.size = Int(lseek(descriptor, 0, SEEK_END))
    state.begun = begun
  }
}
