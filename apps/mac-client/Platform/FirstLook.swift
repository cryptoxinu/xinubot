import Darwin
import Foundation
import os

/// How long the app took from its start until it showed what is kept here. Only the number goes to the log of the system,
/// where `Tools/measure.sh` reads it (rule 30 of L35).
@MainActor enum FirstLook {
  private static let log = Logger(subsystem: "xinu-bot", category: "first-look")
  private static var isTold = false

  static func isThere() {
    guard !isTold else { return }
    isTold = true
    // What was just put into the window is drawn first.
    Task {
      await Task.yield()
      guard let start = began() else { return }
      let time = Int(Date().timeIntervalSince(start) * 1000)
      log.notice("first look after \(time, privacy: .public) ms")
    }
  }

  /// When the system started this process.
  nonisolated static func began() -> Date? {
    var process = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var name = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
    guard sysctl(&name, UInt32(name.count), &process, &size, nil, 0) == 0, size > 0 else {
      return nil
    }
    let time = process.kp_proc.p_un.__p_starttime
    return Date(timeIntervalSince1970: Double(time.tv_sec) + Double(time.tv_usec) / 1_000_000)
  }
}
