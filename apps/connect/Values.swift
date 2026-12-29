import Foundation

enum Failure: String, Error {
  case invalid, permission, account, original, updateRejected, cancelled, unavailable
  static func script(_ number: Int?) -> Failure {
    switch number {
    case -1743, -10004: return .permission
    case -27001: return .account
    case -27002: return .original
    case -10814, -600: return .unavailable
    default: return .invalid
    }
  }
}

// Keep the calendar day that Things displays, without a midnight conversion through UTC.
func deadlineText(_ date: NSAppleEventDescriptor?) -> String? {
  guard let date, date.numberOfItems == 3, let year = date.atIndex(1)?.int32Value,
    let month = date.atIndex(2)?.int32Value, let day = date.atIndex(3)?.int32Value
  else { return nil }
  return String(format: "%04d-%02d-%02d", year, month, day)
}
