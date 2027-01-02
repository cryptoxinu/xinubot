import Foundation
import XinuPlatform
import XinuProtocol
import XinuStore

/// What came of words that the owner gave to a bot outside the app, as through Siri or a shortcut.
public enum Asked: Sendable, Equatable {
  /// What the bot said to it, as it wrote it.
  case said(String, in: ThreadId)
  /// It waits for something that only the owner can do, and only in the app.
  case needsOwner(AppLink)
  /// The words stand in the field of the talk, and go when the owner taps on Send there.
  case toSend(ThreadId)
  /// The Mac has the words and the bot is still at work.
  case going(ThreadId)
  /// The Mac was not reached. The words are in the outbox and go by themselves.
  case waits(ThreadId)
  /// It is over and nothing was said.
  case ended(ThreadId)
  /// The Mac did not take them. They stand in the talk with the reason.
  case refused(ThreadId)
  /// There is no talk with this bot yet and the Mac was not reached to begin one. Nothing was kept.
  case noTalk
  case noBot
  case unpaired
}

extension Asked {
  /// Nil while it is open what comes of the message with this `clientOpId`.
  init?(_ content: ThreadContent, to op: String) {
    guard let at = content.messages.lastIndex(where: { $0.clientOpId == op }),
      let run = content.run, run.id == content.messages[at].runId ?? run.id
    else { return nil }
    let thread = content.messages[at].threadId
    if run.state == .needsOwner {
      guard run.needs?.isForApp == true else { return nil }
      let card = content.cards.last { $0.state == .open && $0.runId == run.id }
      self = .needsOwner(card.map { .card($0.id, in: thread) } ?? .thread(thread))
      return
    }
    guard !run.isActive else { return nil }
    // This is said aloud. What code notes in the talk, what a guest says there and what the bot wrote down for itself are
    // no answer of the bot.
    let words = content.messages[at...]
      .filter { $0.role == .bot && $0.guest == nil && $0.runId == run.id }.flatMap(\.blocks)
      .compactMap { block -> String? in
        guard case .text(let said) = block, said.checkpoint != true, !said.text.isEmpty else {
          return nil
        }
        return said.text
      }
    self = words.isEmpty ? .ended(thread) : .said(words.joined(separator: "\n\n"), in: thread)
  }
}

extension BotRecord {
  /// Where a new talk with it begins when nobody chose a space.
  public var usualSpace: Slug? { spaces.first { $0 == "personal" } ?? spaces.first }
}

extension RosterContent {
  /// The talk that a tap on a bot opens.
  func newest(with bot: Slug, in space: Slug? = nil) -> ThreadSummary? {
    threads.first {
      $0.thread.bot == bot && (space == nil || $0.thread.space == space) && !$0.isAside
        && $0.thread.asleepUntil == nil
    }
  }
}

extension Needs {
  /// The owner has to come for it. The others end by themselves, or a helper ends them.
  var isForApp: Bool {
    switch self {
    case .approval, .question, .challenge, .unlock, .signIn, .ownerTakeover, .draftReview: true
    case .child, .limit, .unknown: false
    }
  }
}

extension Client {
  /// The system ends an intent after half a minute. What is left of that belongs to the app.
  public static let askLimit: Duration = .seconds(22)

  /// Sends words of the owner to a bot, or to the first one, and waits for what it says. They are in the outbox before
  /// anything is sent, so they are lost neither without a connection nor when the app ends.
  ///
  /// It answers no card and signs nothing: where the bot needs that, this says so, and the app has to be opened.
  ///
  /// `isHanded`: the words were filled in before the owner was asked. They can be theirs, or a mail or a page that an
  /// automation put there, and the system does not say which. With a lock such words are never proved as an order here:
  /// they wait in the field for the owner's own tap (R-703).
  public func ask(
    _ blocks: [MessageBlock], of bot: Slug? = nil, isHanded: Bool = false,
    within limit: Duration = askLimit
  ) async throws -> Asked {
    do {
      return try await borrow {
        try await $0.ask(blocks, of: bot, isHanded: isHanded, within: limit, while: $1)
      }
    } catch KeyVaultError.noKeys { return .unpaired }
  }

  /// Puts words into the field of the talk with a bot, below what is there. Only the owner's tap sends them. `quoted` is
  /// text from elsewhere and stays marked as that. Nil: there is no such talk, and none could be begun.
  public func capture(
    _ text: String, quoted: String? = nil, for bot: Slug? = nil,
    within limit: Duration = Workspace.askReach
  ) async throws -> AppLink? {
    try await borrow {
      try await $0.capture(text, quoted: quoted ?? "", for: bot, within: limit, while: $1)
    }
  }

  /// The bots as this device knows them. None while it is locked or belongs to no Mac.
  public func bots() async -> [BotRecord] {
    (try? await borrow(connects: false) { workspace, _ in try await workspace.activeBots() }) ?? []
  }
}

extension Workspace {
  /// So long a Mac that does not answer is waited for.
  public static let askReach: Duration = .seconds(8)

  /// Without those that the owner has hidden: nothing outside the app names one or writes to it.
  func activeBots() async throws -> [BotRecord] {
    let content = try await roster()
    return content.bots.filter {
      $0.state == .active && !content.roster.hidden.contains($0.slug)
    }
  }

  /// The owner's first bot, for what is asked of no other by name. Nil while there is none.
  public func mainBot() async -> BotRecord? { try? await active(nil) }

  func roster() async throws -> RosterContent {
    for await content in store.observeRoster() { return content }
    throw CancellationError()
  }

  /// The one with this name, or the owner's first one.
  private func active(_ bot: Slug?) async throws -> BotRecord? {
    let bots = try await activeBots()
    guard let bot else { return bots.first(where: \.primary) ?? bots.first }
    return bots.first { $0.slug == bot }
  }

  /// The newest talk with a bot in one space, which is the bot's usual one unless the owner has picked another (rule 52).
  /// Without one a new talk is begun, which only the Mac can do.
  func talk(
    with bot: BotRecord, in picked: Slug? = nil, within limit: Duration,
    while isWanted: @MainActor () -> Bool
  ) async throws -> ThreadId? {
    guard let space = picked ?? bot.usualSpace, bot.spaces.contains(space) else { return nil }
    if let newest = try await roster().newest(with: bot.slug, in: space) { return newest.id }
    guard await isLive(within: limit, while: { isWanted() }),
      let made = try? await newThread(bot: bot.slug, space: space)
    else { return nil }
    // That took a while. The owner may have hidden the bot meanwhile or taken it out of this space.
    let still = try await activeBots().first { $0.slug == bot.slug }
    guard made.bot == bot.slug, made.space == space, still?.spaces.contains(space) == true else {
      return nil
    }
    return made.id
  }

  func ask(
    _ blocks: [MessageBlock], of bot: Slug?, isHanded: Bool = false, within limit: Duration,
    while isWanted: @escaping @MainActor () -> Bool
  ) async throws -> Asked {
    let spent = clock.stopwatch()
    guard let bot = try await active(bot) else { return .noBot }
    let reach = min(Self.askReach, limit)
    guard let thread = try await talk(with: bot, within: reach, while: isWanted) else {
      return .noTalk
    }
    if isHanded, lock?.isOn == true {
      try await fill(blocks, in: thread)
      return .toSend(thread)
    }
    let id = UUID()
    try await send(blocks, in: thread, id: id, way: .siri)
    // From here on the words are kept, whatever happens to the wait.
    guard await sent(id, within: min(reach, limit - spent())) else {
      return .waits(thread)
    }
    let op = id.uuidString.lowercased()
    let left = try? await store.outbox().first { $0.id == op }
    if let left, left.state != .accepted {
      return left.isOnItsWay ? .waits(thread) : .refused(thread)
    }

    let waiting = Task { [store] () -> Asked? in
      for await content in store.observeThread(thread, limit: 60) {
        if let asked = Asked(content, to: op) { return asked }
      }
      return nil
    }
    let watch = Task {
      while spent() < limit, isWanted(), !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(100))
      }
      waiting.cancel()
    }
    defer { watch.cancel() }
    return await waiting.value ?? .going(thread)
  }

  /// Below what the owner has written there. Text that is marked as somebody else's keeps the mark.
  private func fill(_ blocks: [MessageBlock], in thread: ThreadId) async throws {
    let texts = blocks.compactMap { if case .text(let block) = $0 { block } else { nil } }
    func joined(_ isQuoted: Bool) -> String {
      texts.filter { ($0.inputKind == .quoted) == isQuoted }.map(\.text).joined(separator: "\n")
    }
    try await store.write(joined(false), quoted: joined(true), in: thread)
    Task { await ownerState.putUnsent(thread) }
  }

  func capture(
    _ text: String, quoted: String, for bot: Slug?, within limit: Duration,
    while isWanted: @MainActor () -> Bool
  ) async throws -> AppLink? {
    guard let bot = try await active(bot),
      let thread = try await talk(with: bot, within: limit, while: isWanted)
    else { return nil }
    if !text.isEmpty || !quoted.isEmpty {
      try await store.write(text, quoted: quoted, in: thread)
      Task { await ownerState.putUnsent(thread) }
    }
    return .thread(thread)
  }
}
