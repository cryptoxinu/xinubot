import Foundation
import LocalAuthentication
import XinuWrist

/// The words that no iPhone has yet, in a file that can be read only while the Watch is unlocked.
struct WatchShelf: WristShelf {
  let file: URL

  static var standard: WatchShelf {
    WatchShelf(file: .applicationSupportDirectory.appending(path: "waiting.json"))
  }

  func read() throws -> Data? {
    guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else {
      return nil
    }
    return try Data(contentsOf: file)
  }

  func write(_ data: Data?) throws {
    guard let data else {
      guard FileManager.default.fileExists(atPath: file.path(percentEncoded: false)) else { return }
      return try FileManager.default.removeItem(at: file)
    }
    try FileManager.default.createDirectory(
      at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: file, options: [.atomic, .completeFileProtection])
  }
}

/// The system knows whether the Watch was unlocked with its passcode and has been on the wrist ever since. Without a
/// passcode, or with "Wrist Detection" off, nobody can say so, and the app shows nothing.
struct WristCheck: WristGuard {
  func isWorn(asks: Bool) async -> Bool {
    #if DEBUG && targetEnvironment(simulator)
      return true
    #else
      let context = LAContext()
      context.interactionNotAllowed = !asks
      return
        (try? await context.evaluatePolicy(
          .deviceOwnerAuthenticationWithWristDetection, localizedReason: "Show your bots")) == true
    #endif
  }
}
