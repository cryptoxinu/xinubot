import Foundation
import OSLog
import Synchronization
import XinuPlatform
import XinuStore
import XinuSync

public typealias NoticeCategory = XinuPlatform.NoticeCategory
public typealias NoticeReply = XinuPlatform.NoticeReply

/// One row of the table of notice categories.
public protocol NoticeKind {
  static var category: NoticeCategory { get }
  /// What an action asks of the daemon. It goes through the outbox, so it needs no connection when the owner taps. Nil
  /// when there is nothing to send.
  static func mutation(_ reply: NoticeReply) -> Mutation?
  /// What this device itself does about it before the Mac knows. Returns the notices that stand in for the Mac's until
  /// then. Nil: it does nothing, and the owner has to hear it when the answer waits.
  static func atOnce(_ reply: NoticeReply, _ notifier: any Notifier, now: Date) async -> [String]?
}

extension NoticeKind {
  public static func atOnce(
    _ reply: NoticeReply, _ notifier: any Notifier, now: Date
  ) async -> [String]? { nil }
}

/// Work for the moment in which the system wakes the app in the background, after a push or for its refresh.
public protocol WakeWork {
  static var id: String { get }
  static func run(_ workspace: Workspace) async throws
}

public enum WakeResult: Sendable, Equatable { case done, failed, outOfTime }

extension Catalog {
  /// The system gives a wake some seconds in all, so no module may take them from the others.
  public nonisolated static let longestWake = Duration.seconds(5)
  private static let log = Logger(subsystem: "xinu-bot", category: "wake")

  /// Runs all of it side by side. The log has the name of the work and how it ended, and nothing of what it was about.
  @discardableResult
  public func wake(
    _ workspace: Workspace, limit: Duration = longestWake
  ) async -> [String: WakeResult] {
    await withTaskGroup { group in
      for (id, work) in wakes {
        group.addTask { (id, await Self.run(work, workspace, limit)) }
      }
      var results: [String: WakeResult] = [:]
      for await (id, result) in group {
        results[id] = result
        Self.log.info("\(id, privacy: .public): \(String(describing: result), privacy: .public)")
      }
      return results
    }
  }

  /// Returns at the limit also when the work does not listen to its cancellation.
  private static func run(
    _ work: @escaping @Sendable (Workspace) async throws -> Void, _ workspace: Workspace,
    _ limit: Duration
  ) async -> WakeResult {
    let (results, continuation) = AsyncStream<WakeResult>.makeStream()
    let working = Task {
      do {
        try await work(workspace)
        continuation.yield(.done)
      } catch { continuation.yield(.failed) }
    }
    let watch = Task {
      try await Task.sleep(for: limit)
      continuation.yield(.outOfTime)
    }
    defer {
      working.cancel()
      watch.cancel()
    }
    for await result in results { return result }
    return .outOfTime
  }
}

/// Carries out what the owner answers on notices, whether the app is open, locked or was only just woken for it. The one
/// listener of the app, from its start to its end.
@MainActor
public final class NoticeDesk {
  private let client: Client
  private let catalog: Catalog
  private var listening: Task<Void, Never>?

  public init(client: Client, catalog: Catalog) {
    self.client = client
    self.catalog = catalog
  }

  public func open() {
    guard listening == nil else { return }
    let notifier = client.platform.notifier
    let (client, catalog) = (client, catalog)
    listening = Task {
      await notifier.set(categories: catalog.categories)
      // Ends when all answers so far stand in the outbox, or never will.
      var before = Task {}
      for await reply in notifier.replies() {
        // They go out in the order in which the owner gave them. One that finds no way to the Mac holds up no other.
        let earlier = before
        let (kept, isKept) = AsyncStream<Void>.makeStream()
        before = Task {
          await earlier.value
          for await _ in kept {}
        }
        Task {
          await Self.take(reply, client, catalog, after: earlier) { isKept.finish() }
          isKept.finish()
          notifier.finished(reply)
        }
      }
    }
  }

  public func close() { listening?.cancel() }

  private static func take(
    _ reply: NoticeReply, _ client: Client, _ catalog: Catalog, after earlier: Task<Void, Never>,
    isKept: @escaping @MainActor () -> Void
  ) async {
    var reply = reply
    var id = UUID()
    if reply.action == NoticeReply.open {
      client.destination = reply.url.flatMap(AppLink.init) ?? client.destination
      // The tap on an answer that nothing could keep sends it, as the notice says.
      guard let unsent = reply.unsent else { return }
      id = unsent.id
      reply = NoticeReply(
        notice: reply.notice, category: reply.category, action: unsent.action, text: unsent.text,
        url: reply.url, actionId: reply.actionId)
    }
    guard let mutation = catalog.mutation(for: reply) else { return }
    let notifier = client.platform.notifier
    let standIns = await catalog.atOnce(reply, notifier, now: Date())
    await earlier.value
    do {
      let isSent = try await client.carry(mutation, id: id, isKept: isKept)
      guard let standIns else {
        if !isSent { await say(NoticeReply.waits, about: reply, client) }
        return
      }
      // The Mac knows of it now and speaks for itself, unless this device holds that one too.
      if isSent, await client.wake({ await catalog.wake($0) }), !standIns.isEmpty {
        await notifier.withdraw(standIns)
      }
    } catch {
      // The answer is not kept anywhere, so the notice comes back, and the thing still waits in the app.
      if let standIns { await notifier.withdraw(standIns) }
      if let text = reply.text {
        await giveBack(UnsentReply(id: id, action: reply.action, text: text), of: reply, client)
      } else {
        await say(Notice.plainBody, about: reply, client)
      }
    }
  }

  /// The words of the owner are nowhere any more, so the notice itself holds them, and says them where the owner lets it.
  private static func giveBack(_ unsent: UnsentReply, of reply: NoticeReply, _ client: Client) async
  {
    let what = client.showsWords ? "“\(unsent.text)”" : "Your answer"
    await client.platform.notifier.show(
      Notice(
        id: reply.notice, title: Notice.plainTitle,
        body: "\(what) was not sent. Tap to send it again.", category: reply.category,
        url: reply.url, actionId: reply.actionId, comesOverApp: true, unsent: unsent))
  }

  private static func say(_ words: String, about reply: NoticeReply, _ client: Client) async {
    await client.platform.notifier.show(
      Notice(id: reply.notice, title: Notice.plainTitle, body: words, url: reply.url))
  }
}
