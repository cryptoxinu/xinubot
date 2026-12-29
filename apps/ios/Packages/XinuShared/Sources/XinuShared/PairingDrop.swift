import Foundation

/// How the code of a new device gets from the part of the app that the system calls to the app itself. That part has no key
/// and no way to the server, and the app has both. A code is a secret for its minutes: it lies here until the app looks,
/// four times a second, and is gone from the disk before the app does anything with it.
public struct PairingDrop: Sendable {
  /// How it ended, for the page of the system.
  public enum End: String, Sendable { case added, failed }
  public enum Failure: Error { case nobodyWaits, notAdded, noWord }

  public static let pause: Duration = .milliseconds(250)
  /// The server gives an adding 95 seconds.
  public static let patience: Duration = .seconds(110)

  let folder: URL
  private var code: URL { folder.appending(path: "code") }
  private var ended: URL { folder.appending(path: "ended") }

  public init(folder: URL) { self.folder = folder }

  // MARK: The app

  /// From now on one code is waited for. What an earlier try left is gone.
  public func open() throws {
    try clear()
    let protection: [FileAttributeKey: Any] = [.protectionKey: FileProtectionType.complete]
    try FileManager.default.createDirectory(
      at: folder, withIntermediateDirectories: true, attributes: protection)
    try folder.keptFromBackup()
  }

  public func clear() throws {
    guard isOpen else { return }
    try FileManager.default.removeItem(at: folder)
  }

  /// The code, once. Nil while none is there.
  public func take() throws -> String? {
    guard let data = try? Data(contentsOf: code) else { return nil }
    try FileManager.default.removeItem(at: code)
    return String(decoding: data, as: UTF8.self)
  }

  public func end(_ end: End) throws {
    try Data(end.rawValue.utf8).write(to: ended, options: .atomic)
  }

  // MARK: The part that the system calls

  /// Gives the code to the app that waits for it, and comes back when the server has the device.
  public func hand(
    _ given: String, patience: Duration = Self.patience,
    clock: any Clock<Duration> = ContinuousClock()
  ) async throws {
    guard isOpen else { throw Failure.nobodyWaits }
    try Data(given.utf8).write(to: code, options: [.atomic, .completeFileProtection])
    // Also when nobody took it.
    defer { try? FileManager.default.removeItem(at: code) }
    for _ in 0..<Int(patience / Self.pause) {
      if let data = try? Data(contentsOf: ended) {
        guard End(rawValue: String(decoding: data, as: UTF8.self)) == .added else {
          throw Failure.notAdded
        }
        return
      }
      try await clock.sleep(for: Self.pause)
    }
    throw Failure.noWord
  }

  private var isOpen: Bool {
    FileManager.default.fileExists(atPath: folder.path(percentEncoded: false))
  }
}
