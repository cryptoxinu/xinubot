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
    private var files = 0
    private var fileThreads: [ThreadId?] = []
    public fileprivate(set) var tasksByBot: [Slug: Int] = [:]
    public fileprivate(set) var tasksBySpace: [Slug: Int] = [:]
    public fileprivate(set) var abilitiesByBot: [Slug: Int] = [:]
    public fileprivate(set) var purges = 0

    /// Several frames can arrive between two observations. Keep a bounded window of talk IDs.
    /// An unknown talk, a digest change or a gap longer than the window needs a fresh read.
    fileprivate mutating func fileChanged(in thread: ThreadId?) {
      files += 1
      if fileThreads.count == 32 { fileThreads.removeFirst() }
      fileThreads.append(thread)
    }

    public func filesChanged(since before: Library, in includes: (ThreadId) -> Bool) -> Bool {
      let count = files - before.files
      guard count >= 0, count <= fileThreads.count else { return true }
      return fileThreads.suffix(count).contains { id in id.map(includes) ?? true }
    }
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
      case .healthChanged(let change) where change.component == "library_files":
        library.fileChanged(in: nil)
      case .healthChanged: health += 1
      case .usageRecorded, .budgetWarning, .budgetReached: spending += 1
      case .grantChanged, .proposalCreated, .proposalResolved, .homeChanged, .botChanged:
        rules += 1
      case .computerChanged: computers += 1
      case .exportState: exports += 1
      case .automationChanged: automations += 1
      case .updateState: updates += 1
      case .taskChanged(let change):
        let task = change.task
        library.tasksBySpace[task.space, default: 0] += 1
        if let from = task.fromBot { library.tasksByBot[from, default: 0] += 1 }
        if let to = task.toBot, to != task.fromBot { library.tasksByBot[to, default: 0] += 1 }
      case .taskSaved(let change): library.abilitiesByBot[change.bot, default: 0] += 1
      case .purgeApplied: library.purges += 1
      case .messageCreated(let new):
        if new.message.blocks.contains(where: { if case .attachment = $0 { true } else { false } })
        {
          library.fileChanged(in: new.message.threadId)
        }
      case .messageBlock(let change):
        if case .attachment = change.block { library.fileChanged(in: event.threadId) }
      case .cardCreated(let new):
        if case .file = new.card.body { library.fileChanged(in: new.card.threadId) }
        if case .notice(let notice) = new.card.body, notice.code == "update_available" {
          updates += 1
        }
      case .cardUpdated(let change):
        if case .file = change.card.body { library.fileChanged(in: change.card.threadId) }
      case .cardSeen(let change):
        if case .file = change.card.body { library.fileChanged(in: change.card.threadId) }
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
