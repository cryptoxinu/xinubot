import Foundation
import XinuPlatform
import XinuProtocol
import XinuSecurity

/// What a phone gets as a push comes to a Mac over a line of its own, for as long as the app runs there: open, locked or
/// without a window (rules 26 and 27 of L35). The daemon decides what is worth a notice, how long it waits and when it
/// goes away, as it does for the phones. Here it is only shown.
actor NoticeLine {
  private let daemon: Daemon
  /// Nobody else uses the way to the host, so it ends with this.
  private let isItsOwn: Bool
  private let notifier: any Notifier
  private let files: (any OwnerFiles)?
  private let clock: any Clock<Duration>
  /// What the owner lets this device show (S2).
  private let preview: @Sendable (PushBody) -> PushNotice
  private let isAttended: @Sendable () async -> Bool
  /// Called when the daemon's own signature says that this device was revoked.
  private let onRevoked: @Sendable () async -> Void

  private var loop: Task<Void, Never>?
  private var isStopped = false
  private var nap: Task<Void, Never>?
  private var telling: Task<Void, Never>?
  private var socket: (any Socket)?
  private var heard: ContinuousClock.Instant = .now

  init(
    daemon: Daemon, isItsOwn: Bool, files: (any OwnerFiles)? = nil, notifier: any Notifier,
    clock: any Clock<Duration>,
    preview: @escaping @Sendable (PushBody) -> PushNotice,
    isAttended: @escaping @Sendable () async -> Bool,
    onRevoked: @escaping @Sendable () async -> Void
  ) {
    self.daemon = daemon
    self.isItsOwn = isItsOwn
    self.notifier = notifier
    self.files = files
    self.clock = clock
    self.preview = preview
    self.isAttended = isAttended
    self.onRevoked = onRevoked
  }

  func start() {
    guard loop == nil, !isStopped else { return }
    loop = Task { await run() }
  }

  /// The line is over at once. It returns when nothing of it can come to the screen any more.
  func stop() async {
    isStopped = true
    loop?.cancel()
    nap?.cancel()
    socket?.close()
    await telling?.value
  }

  /// What is on its way to the system when the line stops is there before `stop` returns, so it can be taken back.
  private func tell(_ work: @escaping @Sendable (any Notifier) async -> Void) async {
    guard !isStopped else { return }
    let telling = Task { [notifier] in await work(notifier) }
    self.telling = telling
    await telling.value
  }

  private func run() async {
    let way = daemon.transport
    let paths = Task { [weak self] in
      for await _ in way.pathChanges { await self?.pathChanged() }
    }
    var pauses = Pauses.listening
    while !Task.isCancelled {
      let began = ContinuousClock.now
      do { try await follow() } catch DaemonError.refused(let body)
        where body.code == .deviceRevoked
      {
        await onRevoked()
        break
      } catch {}
      if began.duration(to: .now) >= pauses.longest { pauses.reset() }
      if !Task.isCancelled { await rest(pauses.next()) }
    }
    paths.cancel()
    if isItsOwn { way.close() }
  }

  private func rest(_ pause: Duration) async {
    let nap = Task { [clock] in
      _ = try? await clock.sleep(for: pause * .random(in: 0.8...1.2))
    }
    self.nap = nap
    await nap.value
  }

  /// The way out is another one, and a line over the old one can be dead without a word.
  private func pathChanged() {
    socket?.close()
    nap?.cancel()
  }

  /// One line, from its beginning to its end. What came while there was none waits at the daemon.
  private func follow() async throws {
    _ = try await daemon.hello()
    let socket: any Socket
    do { socket = try await open() } catch {
      try Task.checkCancellation()
      // Whether the pairing has ended counts only when it is signed, and the answer to this is.
      _ = try await daemon.send("GET", "/health")
      throw error
    }
    self.socket = socket
    heard = .now
    let watch = watchForSilence(socket)
    defer {
      watch.cancel()
      socket.close()
      self.socket = nil
    }
    while true {
      try Task.checkCancellation()
      let text = try await socket.receive()
      try Task.checkCancellation()
      heard = .now
      try await take(Data(text.utf8), on: socket)
    }
  }

  private func open() async throws -> any Socket {
    let opening = Task { [daemon] in
      try await daemon.stream("/notices", epoch: daemon.epoch ?? 1, after: 0)
    }
    let limit = Task {
      if (try? await Task.sleep(for: SyncEngine.openLimit)) != nil { opening.cancel() }
    }
    defer { limit.cancel() }
    return try await withTaskCancellationHandler {
      try await opening.value
    } onCancel: {
      opening.cancel()
    }
  }

  /// It wakes when a line could be dead, and not to look at one that lives.
  private func watchForSilence(_ socket: any Socket) -> Task<Void, Never> {
    Task { [clock] in
      while !Task.isCancelled {
        let quiet = heard.duration(to: .now)
        if quiet >= SyncEngine.quietLimit { return socket.close() }
        try? await clock.sleep(
          for: SyncEngine.nextLook(after: quiet, isWatched: false), tolerance: SyncEngine.lookSlack)
      }
    }
  }

  private struct Word: Decodable { let type: String? }

  private func take(_ data: Data, on socket: any Socket) async throws {
    let decoder = JSONDecoder()
    switch (try? decoder.decode(Word.self, from: data))?.type {
    case "files.request":
      let frame = try decoder.decode(LiveFrame.self, from: data)
      if case .filesRequest(let request) = frame.payload {
        Task { [daemon, files] in await daemon.answerFiles(request, using: files) }
      }
    case "show":
      let show = try decoder.decode(NoticeShow.self, from: data)
      await self.show(show)
      try Task.checkCancellation()
      try await say(NoticeGot(id: show.id), on: socket)
    case "gone":
      let gone = try decoder.decode(NoticeGone.self, from: data)
      await tell {
        await $0.withdraw(gone.notices)
        await $0.withdraw(gone.held ?? [])
      }
      try Task.checkCancellation()
      if let id = gone.id { try await say(NoticeGot(id: id), on: socket) }
    case "badge":
      let badge = try decoder.decode(NoticeBadge.self, from: data).badge
      await tell { await $0.setBadge(badge) }
    // The line lives, or a newer daemon says something that this app does not know.
    default: break
    }
  }

  private func say(_ got: NoticeGot, on socket: any Socket) async throws {
    try await socket.send(String(decoding: JSONEncoder().encode(got), as: UTF8.self))
  }

  func show(_ message: NoticeShow) async {
    let body = message.body
    let overApp = await !isAttended()
    await tell { [preview] notifier in
      // This Mac may already have rung for it by itself.
      let isThere = body.once == true ? await notifier.delivered().contains(message.notice) : false
      if !isThere {
        await notifier.show {
          let offered = preview(body)
          return Notice(
            id: message.notice, title: offered.words?.title ?? Notice.plainTitle,
            body: offered.words?.body ?? Notice.plainBody, category: body.kind,
            level: Notice.Level(message.level), rings: message.level != .passive,
            url: URL(string: body.url), group: body.talk, actionId: body.actionId,
            comesOverApp: overApp, picture: offered.picture)
        }
      }
      if let badge = body.badge { await notifier.setBadge(badge) }
    }
  }
}

extension Notice.Level {
  fileprivate init(_ level: NoticeShow.Level) {
    self =
      switch level {
      case .passive: .passive
      case .timeSensitive: .timeSensitive
      case .active, .unknown: .active
      }
  }
}
