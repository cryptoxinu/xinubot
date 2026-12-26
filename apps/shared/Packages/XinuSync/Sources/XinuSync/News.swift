import Observation
import XinuProtocol

/// Says that something changed which no table of this device holds. A screen that shows it reads it again then.
@MainActor @Observable
public final class News {
  /// The parts of the Mac, and the rows of "Set up".
  public private(set) var health = 0
  public private(set) var spending = 0
  /// Permissions, and changes that wait for a signature.
  public private(set) var rules = 0
  @ObservationIgnored var onDevices: (() -> Void)?
  @ObservationIgnored var onArrival: ((DeviceId, Millis) -> Void)?

  func take(_ events: [EventFrame]) {
    for event in events {
      switch event.payload {
      case .healthChanged: health += 1
      case .usageRecorded, .budgetWarning, .budgetReached: spending += 1
      case .grantChanged, .proposalCreated, .proposalResolved, .homeChanged: rules += 1
      case .deviceChanged: onDevices?()
      case .deviceEnrolled(let new):
        onArrival?(new.device.id, event.at)
        onDevices?()
      default: break
      }
    }
  }
}
