import Observation
import XinuProtocol

/// Says that something changed which no table of this device holds. A screen that shows it reads it again then.
@MainActor @Observable
public final class News {
  /// The parts of the Mac, and the rows of "Set up".
  public private(set) var sent = 0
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
    public fileprivate(set) var notesByFolder: [String: Int] = [:]
    public fileprivate(set) var access = 0
    public fileprivate(set) var purges = 0

    /// A commit may name a single file or the common folder of several edits.
    /// Keep only the folder, never individual note names.
    fileprivate mutating func homeChanged(_ path: String) {
      let parts = path.split(separator: "/")
      guard parts.isEmpty || parts.first == "bots" || parts.first == "spaces" else { return }
      if parts.count < 3 {
        access += 1
      } else if parts[2] == "notes" {
        notesByFolder[parts.prefix(3).joined(separator: "/"), default: 0] += 1
      } else if parts[0] == "bots", parts[2] == "skills" {
        abilitiesByBot[String(parts[1]), default: 0] += 1
      } else if parts[2] == "sharing.yaml" || parts[2] == "BOT.yaml" {
        access += 1
      }
    }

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
  /// A text order may have resolved in a talk.
  public private(set) var textOrders = 0
  /// What a row of the day can come from. There is no event for the day itself.
  public private(set) var today = 0
  /// A system ran, changed or drew a page.
  public private(set) var systems = 0
  /// Rows of a tracker that were added, changed or removed, by the space and the name of the tracker.
  public private(set) var records: [String: Int] = [:]
  /// A meeting began or ended, or its notes are written.
  public private(set) var meetings = 0
  /// How far an update is, and a new version that can be had.
  public private(set) var updates = 0
  /// The log of the Mac no longer goes back to what this device heard last, so something may have been deleted for good
  /// that it does not know of. A page that keeps copies shows none of them until this is over.
  public private(set) var isUnsure = false
  /// So often the log was jumped over. What changed in between came as no event of its own.
  public private(set) var jumps = 0
  /// When the Mac is expected back from the restart that the owner prepared. Nil: none is on its way.
  public private(set) var macBackAt: Millis?
  /// What the Mac said as it stopped everything, for its battery or its UPS was nearly empty. Nil: it is not.
  public private(set) var emptied: HostLowPower?
  @ObservationIgnored var onDevices: (() -> Void)?
  @ObservationIgnored var onArrival: ((DeviceId, Millis) -> Void)?

  func lostTrack() { if !isUnsure { isUnsure = true } }
  /// The log goes back that far after all, and every event of it is in.
  func keptTrack() { if isUnsure { isUnsure = false } }

  /// A snapshot took the place of the events. `isReplaced`: the Mac came back from a backup, so what was read of it
  /// before is not what it has now.
  func caughtUp(_ missed: [MissedEntry], isReplaced: Bool) {
    jumps += 1
    if isReplaced || missed.contains(where: { $0.kind == .purge }) { library.purges += 1 }
    isUnsure = false
    // What happened in between is not known, so neither is said any more.
    (macBackAt, emptied) = (nil, nil)
  }

  /// The Mac goes on by itself this long after the time that was named, if nobody has restarted it.
  public nonisolated static let givesUp: Millis = 30 * 60_000

  /// Any pause without a time says that the restart is off, and that something else still holds everything back.
  nonisolated static func backAt(_ before: Millis?, after event: EventFrame.Payload) -> Millis? {
    switch event {
    case .hostRestarting(let restart): restart.expectedBackAt
    case .systemPaused(let pause) where pause.by == "restart": pause.nextExpectedAt
    case .systemPaused(let pause) where pause.nextExpectedAt == nil: nil
    case .hostReturned, .systemResumed: nil
    default: before
    }
  }

  func take(_ events: [EventFrame]) {
    if events.contains(where: Self.isOfToday) { today += 1 }
    for event in events {
      macBackAt = Self.backAt(macBackAt, after: event.payload)
      switch event.payload {
      case .healthChanged(let change) where change.component == "library_files":
        library.fileChanged(in: nil)
      case .healthChanged(let change):
        if change.component == "host.battery", change.state == "ok" { emptied = nil }
        health += 1
      case .hostRestarting: health += 1
      case .hostReturned, .systemResumed:
        emptied = nil
        health += 1
      case .hostLowPower(let power):
        emptied = power
        health += 1
      case .usageRecorded, .budgetWarning, .budgetReached: spending += 1
      case .homeChanged(let change):
        rules += 1
        library.homeChanged(change.path)
      case .grantChanged, .botChanged:
        rules += 1
        library.access += 1
      case .proposalResolved(let change):
        rules += 1
        if change.proposal.state == .accepted { library.access += 1 }
      case .proposalCreated: rules += 1
      case .computerChanged: computers += 1
      case .exportState: exports += 1
      case .automationChanged: automations += 1
      case .threadUpdated: textOrders += 1
      case .systemChanged: systems += 1
      case .recordChanged(let change):
        records["\(change.space)/\(change.collection)", default: 0] += 1
      case .updateState: updates += 1
      case .meetingChanged: meetings += 1
      case .installationChanged:
        health += 1
        updates += 1
      case .taskChanged(let change):
        let task = change.task
        library.tasksBySpace[task.space, default: 0] += 1
        if let from = task.fromBot { library.tasksByBot[from, default: 0] += 1 }
        if let to = task.toBot, to != task.fromBot { library.tasksByBot[to, default: 0] += 1 }
      case .taskSaved(let change): library.abilitiesByBot[change.bot, default: 0] += 1
      case .actionState: sent += 1
      case .purgeApplied:
        sent += 1
        library.purges += 1
      case .messageCreated(let new):
        if new.message.blocks.contains(where: { if case .attachment = $0 { true } else { false } })
        {
          library.fileChanged(in: new.message.threadId)
        }
      case .messageBlock(let change):
        if case .attachment = change.block { library.fileChanged(in: event.threadId) }
      case .cardCreated(let new):
        sent += 1
        if case .file = new.card.body { library.fileChanged(in: new.card.threadId) }
        if case .notice(let notice) = new.card.body, notice.code == "update_available" {
          updates += 1
        }
      case .cardUpdated(let change):
        sent += 1
        if case .file = change.card.body { library.fileChanged(in: change.card.threadId) }
      case .cardSeen(let change):
        if case .file = change.card.body { library.fileChanged(in: change.card.threadId) }
      case .deviceChanged(let change):
        // Attachments sent before the owner confirms a device can become visible later.
        switch change.change {
        case .renamed, .approvalKeyReplaced, .approvalKeyDropped: break
        case .vouched, .revoked, .paired, .unknown: library.fileChanged(in: nil)
        }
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
    case .inboxChanged, .cardCreated, .cardUpdated, .automationChanged, .purgeApplied,
      .findChanged:
      true
    default: false
    }
  }
}
