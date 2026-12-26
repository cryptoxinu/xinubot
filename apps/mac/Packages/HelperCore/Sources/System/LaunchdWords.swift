import Foundation

/// Reads what `launchctl` prints.
public enum LaunchdWords {
  /// Of `print-disabled`: whether this job is switched off. Nil when that cannot be told.
  public static func isDisabled(_ label: String, in output: String) -> Bool? {
    guard output.contains("disabled services = {") else { return nil }
    let line = output.split(separator: "\n").first { $0.contains("\"\(label)\" =>") }
    guard let line else { return false }
    let word = line.split(separator: " ").last
    return word == "disabled" ? true : word == "enabled" ? false : nil
  }
}
