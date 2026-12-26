import Observation
import XinuProtocol

/// Says that something changed which no table of this device holds. A screen that shows it reads it again then.
@MainActor @Observable
public final class News {
  /// The parts of the Mac, and the rows of "Set up".
  public private(set) var health = 0
  public private(set) var spending = 0
  /// Permissions, changes that wait for a signature, and the owner's files.
  public private(set) var rules = 0
  public private(set) var devices = 0
  /// Reminders and other work that begins by itself.
  public private(set) var automations = 0
  /// What a row of the day can come from. There is no event for the day itself.
  public private(set) var today = 0
  @ObservationIgnored var onDevices: (() -> Void)?
  @ObservationIgnored var onArrival: ((DeviceId, Millis) -> Void)?

  func take(_ events: [EventFrame]) {
    if events.contains(where: Self.isOfToday) { today += 1 }
    for event in events {
      switch event.payload {
      case .healthChanged: health += 1
      case .usageRecorded, .budgetWarning, .budgetReached: spending += 1
      case .grantChanged, .proposalCreated, .proposalResolved, .homeChanged, .botChanged:
        rules += 1
      case .automationChanged: automations += 1
      case .deviceChanged:
        devices += 1
        onDevices?()
      case .deviceEnrolled(let new):
        devices += 1
        onArrival?(new.device.id, event.at)
        onDevices?()
      default: break
      }
    }
  }

  /// What is purged can be in a row, too.
  private static func isOfToday(_ event: EventFrame) -> Bool {
    switch event.payload {
    case .inboxChanged, .cardCreated, .cardUpdated, .automationChanged, .purgeApplied: true
    default: false
    }
  }
}
