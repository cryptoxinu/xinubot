import Foundation
import XinuProtocol

/// Why a try-out is not there for this device any more, as the Mac signed it.
public enum TryOutEnd: Sendable, Equatable {
  /// It was deleted, its days are over, or it stands still.
  case gone
  /// This device was paired after the copy was made, so the copy does not know it.
  case cameLater
}

extension ErrorBody {
  var tryOutEnd: TryOutEnd? {
    switch details?["reason"] {
    case .string("no_try"): .gone
    case .string("not_in_try"): .cameLater
    default: nil
    }
  }
}
