import SwiftUI
import XinuCompat
import XinuSync

/// What is said of the right to approve, the same wherever it is asked about.
extension Approving {
  var title: LocalizedStringResource {
    switch self {
    case .yes: "This \(Compat.deviceWord) can approve"
    case .resting: "This \(Compat.deviceWord) cannot approve right now"
    case .changed, .hostHere, .noSensor, .noKey: "This \(Compat.deviceWord) cannot approve"
    }
  }

  /// Why, and what helps.
  var line: LocalizedStringResource {
    switch self {
    case .yes:
      "What you approve is signed here with \(Compat.isPhone ? "your face or finger" : "Touch ID"). The app locks when you have been away for five minutes."
    case .changed:
      "The face or finger that it knows has changed. You can still read, write and say no. Pair again to approve."
    case .resting:
      Compat.isPhone
        ? "Face ID or Touch ID rests after too many tries, or is switched off for this app. Lock the iPhone and unlock it with its code."
        : "Touch ID cannot be reached. Open the lid, or lock this Mac and unlock it with its password."
    case .hostHere:
      "Your bots live on this Mac, so it approves nothing: whoever got into it would have both. Your other devices approve."
    case .noSensor: "It has no Touch ID to approve with. Your other devices approve."
    case .noKey: "It never got a key to approve with. Pair again to give it one."
    }
  }

  /// One line in a list.
  var short: LocalizedStringResource {
    switch self {
    case .yes: "It can approve."
    case .changed, .noKey: "It cannot approve. Pair it again."
    case .resting: "It cannot approve right now."
    case .hostHere, .noSensor: "Your other devices approve."
    }
  }

  /// Beside a button that stays grey.
  var hint: LocalizedStringResource? {
    switch self {
    case .yes: nil
    case .changed, .noKey: "This \(Compat.deviceWord) cannot approve. Pair it again to change that."
    case .resting: line
    case .hostHere, .noSensor: "This \(Compat.deviceWord) cannot approve. Do it on another device."
    }
  }
}

extension Client {
  /// An iPhone scans the code of the Mac. A Mac shows one of its own.
  func pairAgain() {
    if Compat.isPhone { beginPairing(.newKeys) } else { beginOffer(name: Compat.deviceName) }
  }
}
