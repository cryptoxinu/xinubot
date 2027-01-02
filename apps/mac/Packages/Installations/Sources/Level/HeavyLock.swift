import Foundation

#if canImport(Darwin)
  import Darwin
#else
  import Glibc
#endif

/// The one lock of the host for heavy jobs: an empty file of root that says taken or free (R-246, point 7). It is opened for
/// reading alone, so nobody can write a byte into it, and the system lets go of it when its holder ends, however it ends.
public final class HeavyLock: Sendable {
  public enum Try: Sendable {
    /// Held until this is let go of.
    case held(Held)
    case taken
    /// Nobody else was ever added here, so nothing waits.
    case absent
  }
  public final class Held: Sendable {
    let file: Int32
    fileprivate init(_ file: Int32) { self.file = file }
    deinit {
      // A duplicate can outlive this descriptor, for instance between fork and exec.
      // Closing alone would leave the next job waiting for the last copy to close.
      _ = flock(file, LOCK_UN)
      close(file)
    }
  }

  let path: String
  public init(_ paths: HostPaths = .standard) { path = paths.heavyLock }

  public func take() -> Try {
    let file = open(path, O_RDONLY | O_CLOEXEC | O_NOFOLLOW)
    // Whatever stands in the way of opening it, it is a courtesy and never a permission.
    guard file >= 0 else { return .absent }
    if flock(file, LOCK_EX | LOCK_NB) == 0 { return .held(Held(file)) }
    close(file)
    return .taken
  }
}
