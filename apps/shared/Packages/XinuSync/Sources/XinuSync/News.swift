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
  /// The computers of the bots: who works there, and who holds one.
  public private(set) var computers = 0
  /// How far an export of this device is.
  public private(set) var exports = 0
  /// Reminders and other work that begins by itself.
  public private(set) var automations = 0
  /// How far an update is, and a new version that can be had.
  public private(set) var updates = 0
  @ObservationIgnored var onDevices: (() -> Void)?
  @ObservationIgnored var onArrival: ((DeviceId, Millis) -> Void)?

  func take(_ events: [EventFrame]) {
    for event in events {
      switch event.payload {
      case .healthChanged: health += 1
      case .usageRecorded, .budgetWarning, .budgetReached: spending += 1
      case .grantChanged, .proposalCreated, .proposalResolved, .homeChanged, .botChanged:
        rules += 1
      case .computerChanged: computers += 1
      case .exportState: exports += 1
      case .automationChanged: automations += 1
      case .updateState: updates += 1
      case .cardCreated(let new):
        if case .notice(let notice) = new.card.body, notice.code == "update_available" {
          updates += 1
        }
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
}
