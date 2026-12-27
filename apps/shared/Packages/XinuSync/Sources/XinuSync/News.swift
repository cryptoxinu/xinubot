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
  /// Keep the Library's independent lists current without restarting a search for every line of a talk.
  public struct Library: Equatable, Sendable {
    public fileprivate(set) var files = 0
    public fileprivate(set) var tasks = 0
    public fileprivate(set) var abilities = 0
    public fileprivate(set) var purges = 0
  }
  public private(set) var library = Library()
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
      case .taskChanged: library.tasks += 1
      case .taskSaved: library.abilities += 1
      case .purgeApplied: library.purges += 1
      case .messageCreated(let new):
        if new.message.blocks.contains(where: { if case .attachment = $0 { true } else { false } })
        {
          library.files += 1
        }
      case .messageBlock(let change):
        if case .attachment = change.block { library.files += 1 }
      case .cardCreated(let new):
        if case .file = new.card.body { library.files += 1 }
        if case .notice(let notice) = new.card.body, notice.code == "update_available" {
          updates += 1
        }
      case .cardUpdated(let change):
        if case .file = change.card.body { library.files += 1 }
      case .cardSeen(let change):
        if case .file = change.card.body { library.files += 1 }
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
