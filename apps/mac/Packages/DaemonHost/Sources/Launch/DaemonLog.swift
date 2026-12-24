import Foundation
import Synchronization

/// What the daemon writes about itself, in `logs/` of the data folder: one file and the one before it.
public final class DaemonLog: Sendable {
  private struct Open {
    var handle: FileHandle?
    var size = 0
  }
  private let file: URL
  private let largest: Int
  private let state = Mutex(Open())

  public init(folder: URL, largest: Int = 10 * 1024 * 1024) {
    file = folder.appending(path: "daemon.log")
    self.largest = largest
  }

  /// A line that cannot be kept is lost; the daemon goes on.
  public func write(_ data: Data) {
    state.withLock { state in
      if state.handle == nil || state.size + data.count > largest { open(&state) }
      guard let handle = state.handle, (try? handle.write(contentsOf: data)) != nil else { return }
      state.size += data.count
    }
  }

  private func open(_ state: inout Open) {
    let manager = FileManager.default
    let path = file.path(percentEncoded: false)
    try? state.handle?.close()
    state.handle = nil
    try? manager.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o700])
    let size = (try? manager.attributesOfItem(atPath: path)[.size] as? Int) ?? 0
    if size >= largest || state.size > 0 {
      let old = file.deletingPathExtension().appendingPathExtension("1.log")
      try? manager.removeItem(at: old)
      try? manager.moveItem(at: file, to: old)
    }
    let descriptor = Darwin.open(
      path, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW | O_CLOEXEC, 0o600)
    guard descriptor >= 0 else { return }
    state.handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
    state.size = Int(lseek(descriptor, 0, SEEK_END))
  }
}
