import Foundation
import Observation
import Synchronization
import XinuProtocol
import XinuSigning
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

/// Brings the files of waiting messages to the host. Each file goes on its own, so one that breaks off begins again
/// without the others, and nothing else that the owner does waits behind a large one. A large one goes in parts, and the
/// store knows which are up: after a cut, or an end of the app, only the others go. `Transfers` says whose turn it is.
actor Uploads {
  /// So many files are looked at together. Fewer of them move.
  private static let atOnce = 10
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
    let parts = await store.parts(of: sha)
    let told: @Sendable (Double) -> Void = { [shares] share in
      Task { @MainActor in
        // A late word about an earlier try does not take the share back.
        if share > shares.bySha[sha] ?? 0, share < 1 { shares.set(sha, share) }
      }
    }
    do {
      if parts.isEmpty {
        try await engine.transfers.inTurn(.up, sha) {
          try await engine.provenForFiles().upload(file, as: sha, name: sha, share: told)
        }
      } else {
        try await bring(parts, of: sha, file, engine, told)
      }
      guard !Task.isCancelled else { return }
      try await store.uploaded(sha, from: parts.map(\.sha), at: engine.daemon.now().millis)
      await engine.daemon.transport.endUpload(sha)
      pauses[sha] = nil
      await done(sha)
      // A look at the store that came before `done` found the file up and ended this task. In an ended task the store
      // answers nothing, and the message would wait for the next reason to send.
      Task { await engine.flush() }
    } catch {
      guard !Task.isCancelled else { return }
      await shares.set(sha, 0)
      if case DaemonError.refused(let body) = error, !body.leavesTheFile {
        try? await store.refuse(naming: sha, error: body.code, maxBytes: body.maxBytes)
      } else {
        rest(sha)
      }
      await done(sha)
    }
  }

  /// Brings the parts that are not up yet side by side, and has the host put them together.
  private func bring(
    _ parts: [Store.Part], of sha: Sha256, _ file: Store.OwnFile, _ engine: SyncEngine,
    _ share: @escaping @Sendable (Double) -> Void
  ) async throws {
    let (daemon, transfers) = (await engine.daemon, engine.transfers)
    let names = parts.map(\.sha)
    let up = try await store.areUp(names, at: daemon.now().millis)
    let sum = PartShares(parts, up: up, tell: share)
    var asked = up
    let missing = parts.enumerated().filter { asked.insert($0.element.sha).inserted }
    let errors = await withTaskGroup(of: (any Error)?.self) { [store] group in
      for (number, part) in missing {
        group.addTask {
          do {
            let name = "\(sha)-\(number)"
            try await transfers.inTurn(.up, sha) {
              try await engine.provenForFiles().upload(
                part.file, as: part.sha, name: name, to: "/blobs/parts"
              ) {
                sum.set(part.sha, $0)
              }
            }
            try await store.uploaded(part.sha, at: daemon.now().millis)
            await daemon.transport.endUpload(name)
            return nil
          } catch { return error }
        }
      }
      // One that breaks off does not end the others.
      return await group.reduce(into: []) { errors, error in error.map { errors.append($0) } }
    }
    do {
      // What the host said counts more than a line that was cut.
      if let error = errors.first(where: { $0 is DaemonError }) ?? errors.first { throw error }
      try await engine.provenForFiles().join(names, as: sha, size: parts.reduce(0) { $0 + $1.size })
    } catch DaemonError.refused(let body) where body.code == .notFound {
      // It has them no more, as after a purge, or it is a host from before there were parts.
      try await store.forgetParts(names)
      try await transfers.inTurn(.up, sha) {
        try await engine.provenForFiles().upload(file, as: sha, name: sha, share: share)
      }
    } catch DaemonError.refused(let body) where !body.leavesTheFile {
      // The same parts would be refused again, so "Send again" brings each of them anew.
      try await store.forgetParts(names)
      throw DaemonError.refused(body)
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

/// How far a file is whose parts go side by side.
private final class PartShares: Sendable {
  private let sizes: [Sha256: Int]
  private let shares: Mutex<[Sha256: Double]>
  private let tell: @Sendable (Double) -> Void

  init(_ parts: [Store.Part], up: Set<Sha256>, tell: @escaping @Sendable (Double) -> Void) {
    sizes = parts.reduce(into: [:]) { $0[$1.sha, default: 0] += $1.size }
    shares = Mutex(Dictionary(uniqueKeysWithValues: up.map { ($0, 1) }))
    self.tell = tell
    tell(sum)
  }

  private var sum: Double {
    let sent = shares.withLock { $0.reduce(0) { $0 + $1.value * Double(sizes[$1.key] ?? 0) } }
    return sent / Double(max(sizes.values.reduce(0, +), 1))
  }

  func set(_ part: Sha256, _ share: Double) {
    shares.withLock { $0[part] = share }
    tell(sum)
  }
}

extension ErrorBody {
  /// The daemon was restored, or waits for this device's ledger. The engine reads anew and all goes again.
  var needsSnapshot: Bool {
    code == .staleEpoch || details?["reason"] == .string("ledger_pending")
  }
  /// Nothing is wrong with the file. It goes again later, as when an update of the Mac waits for the owner.
  fileprivate var leavesTheFile: Bool { isForNow || needsSnapshot || isWaitingForUpdate }
}

extension Daemon {
  /// Signed anew at each try. The digest that is signed is known, so the file is not read twice for it. The transfer
  /// goes by its name, under which an answer that nobody could take is found again.
  func upload(
    _ file: Store.OwnFile, as sha: Sha256, name: String, to route: String = "/blobs",
    share: @escaping @Sendable (Double) -> Void
  ) async throws {
    let (request, nonce) = try signed(
      "POST", route, .data(Data()), digest: sha, type: "application/octet-stream", mutation: false)
    let (answer, carried) = try await transport.upload(
      request, file, name: name, nonce: nonce, share: share)
    do { try check(answer, digest: sha256Hex(answer.body), carried) } catch {
      // An answer that does not count may not be found again.
      await transport.endUpload(name)
      throw error
    }
  }

  /// Makes one file of parts that are up. The host may be asked again when its answer was lost.
  func join(_ parts: [Sha256], as sha: Sha256, size: Int) async throws {
    let body = JoinBlobs(
      sha256: sha, size: size, parts: parts, mediaType: "application/octet-stream")
    _ = try await send("POST", "/blobs/join", Self.bytes(body))
  }
}
