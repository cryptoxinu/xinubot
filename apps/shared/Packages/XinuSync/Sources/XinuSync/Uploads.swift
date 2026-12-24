import Foundation
import Observation
import XinuProtocol
import XinuStore

/// How far each file of a waiting message has come: from 0, before anything of it left, to 1.
@MainActor @Observable
public final class UploadShares {
  public private(set) var bySha: [Sha256: Double] = [:]

  func set(_ sha: Sha256, _ share: Double?) { bySha[sha] = share }
  func keep(only names: Set<Sha256>, up: Set<Sha256>) {
    let kept = bySha.filter { names.contains($0.key) }.merging(up.map { ($0, 1) }) { $1 }
    if kept != bySha { bySha = kept }
  }
}

/// Brings the files of waiting messages to the host, ten at a time. Each file goes on its own, so one that breaks off
/// begins again without the others, and nothing else that the owner does waits behind a large one.
actor Uploads {
  static let atOnce = 10
  /// The way was cut, or the host said not now.
  private static let again = Pauses([.milliseconds(500), .seconds(2), .seconds(5), .seconds(15)])

  private let store: Store
  private let shares: UploadShares
  private let clock: any Clock<Duration>
  private weak var engine: SyncEngine?
  private var running: [Sha256: Task<Void, Never>] = [:]
  private var resting: [Sha256: Task<Void, Never>] = [:]
  private var pauses: [Sha256: Pauses] = [:]
  /// Ended since the last look at the store began, which may still name them as needed.
  private var ended: Set<Sha256> = []
  private var isLooking = false
  private var looksAgain = false

  init(store: Store, shares: UploadShares, clock: any Clock<Duration>) {
    self.store = store
    self.shares = shares
    self.clock = clock
  }

  func serve(_ engine: SyncEngine) { self.engine = engine }

  /// Compares what is on its way with what the waiting messages need. A file that nothing needs any more stops: its
  /// message was taken back, was purged, or is from before a restore. New ones begin only on a live, verified link.
  func look() async {
    looksAgain = true
    guard !isLooking else { return }
    isLooking = true
    defer { isLooking = false }
    while looksAgain {
      looksAgain = false
      await compare()
    }
  }

  private func compare() async {
    ended = []
    guard let engine, let waiting = try? await store.waitingFiles(at: engine.daemon.now().millis)
    else { return }
    let needed = Set(waiting.needed)
    for (sha, task) in running where !needed.contains(sha) {
      task.cancel()
      running[sha] = nil
      await engine.daemon.transport.endUpload(sha)
    }
    for (sha, rest) in resting where !needed.contains(sha) {
      rest.cancel()
      (resting[sha], pauses[sha]) = (nil, nil)
    }
    await shares.keep(only: needed, up: waiting.up)
    guard await engine.isLive else { return }
    for sha in waiting.needed
    where running[sha] == nil && resting[sha] == nil && !ended.contains(sha)
      && running.count < Self.atOnce
    {
      running[sha] = Task { await carry(sha, engine) }
    }
  }

  /// The link is there again, so nothing has to wait for its next try.
  func hurry() async {
    for rest in resting.values { rest.cancel() }
    (resting, pauses) = ([:], [:])
    await look()
  }

  private func carry(_ sha: Sha256, _ engine: SyncEngine) async {
    guard let file = store.ownFile(sha) else { return await done(sha) }
    do {
      try await engine.daemon.upload(file, as: sha) { [shares] share in
        Task { @MainActor in
          // A late word about an earlier try does not take the share back.
          if share > shares.bySha[sha] ?? 0, share < 1 { shares.set(sha, share) }
        }
      }
      guard !Task.isCancelled else { return }
      try await store.uploaded(sha, at: engine.daemon.now().millis)
      pauses[sha] = nil
      await done(sha)
      await engine.flush()
    } catch {
      guard !Task.isCancelled else { return }
      await shares.set(sha, 0)
      if case DaemonError.refused(let body) = error, !body.isForNow, !body.needsSnapshot {
        try? await store.refuse(naming: sha, error: body.code, maxBytes: body.maxBytes)
      } else {
        rest(sha)
      }
      await done(sha)
    }
  }

  private func done(_ sha: Sha256) async {
    running[sha] = nil
    ended.insert(sha)
    await look()
  }

  private func rest(_ sha: Sha256) {
    let pause = pauses[sha, default: Self.again].next()
    resting[sha] = Task { [clock] in
      guard (try? await clock.sleep(for: pause)) != nil, !Task.isCancelled else { return }
      resting[sha] = nil
      await look()
    }
  }

  /// The store closes. What the system carries goes on, and is asked for at the next opening.
  func stop() {
    for task in [running, resting].flatMap(\.values) { task.cancel() }
    (running, resting) = ([:], [:])
  }
}

extension ErrorBody {
  /// The daemon was restored, or waits for this device's ledger. The engine reads anew and all goes again.
  var needsSnapshot: Bool {
    code == .staleEpoch || details?["reason"] == .string("ledger_pending")
  }
}

extension Daemon {
  /// Signed anew at each try. The name of the file is the digest that is signed, so it is not read twice for it.
  func upload(
    _ file: Store.OwnFile, as sha: Sha256, share: @escaping @Sendable (Double) -> Void
  ) async throws {
    let (request, nonce) = try signed(
      "POST", "/blobs", digest: sha, type: "application/octet-stream", mutation: false)
    let (answer, carried) = try await transport.upload(
      request, file, name: sha, nonce: nonce, share: share)
    _ = try checked(answer, nonce: carried)
  }
}
