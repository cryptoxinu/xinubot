import Foundation
import Observation
import UniformTypeIdentifiers
import XinuFeatures
import XinuPlatform
import XinuProtocol
import XinuSecurity
import XinuShared
import XinuSync

/// Shows what waits from other apps as soon as this one is open, and sends each only when the owner taps Send.
@MainActor @Observable
final class ShareDesk {
  /// What the owner is asked about now.
  private(set) var shown: ShareEnvelope?
  private(set) var bots: [BotRecord] = []
  private(set) var isSending = false
  /// What has just gone into the vault. Nothing was asked: the owner said where it belongs when they shared it.
  private(set) var kept: [HandedOver.Kept] = []
  let pin = PinPresenter()
  /// What went without being sent, or why sending did not work.
  var note: String?
  /// What the owner should know before this one goes. The next tap on Send is the answer.
  private(set) var asks: Set<Doubt> = []

  enum Doubt: Hashable {
    /// The first photo of all that goes to a bot.
    case photo
  }

  /// Said once while it goes. The owner told it to go, so this asks nothing (R-547).
  static let tells =
    "Xinu Bot could not take out where a file you shared was made or with which camera. It goes along as it is."

  private let client: Client
  private let folder: SharedFolder?
  private let identities: any IdentityStore
  private let keys: any KeyVault
  private let now: @MainActor () -> Date
  private let defaults: UserDefaults
  @ObservationIgnored private var waiting: [ShareEnvelope] = []
  @ObservationIgnored private var isLooking = false
  /// How many things of an envelope are in the vault already, after a try that ended in the middle.
  @ObservationIgnored private var done: [UUID: Int] = [:]
  /// What the owner has decided on since the last look began. That look may have read it before.
  @ObservationIgnored private var decided: Set<UUID> = []
  /// Something was on its way when a look was due.
  @ObservationIgnored private var looksAgain = false

  /// An extension does not live this long, so what it has not finished by then stays unfinished.
  private static let unfinished: TimeInterval = 60 * 60

  /// `folder` is nil in a build that has no app group.
  init(
    client: Client, folder: SharedFolder?, identities: any IdentityStore, keys: any KeyVault,
    now: @escaping @MainActor () -> Date = { Date() }, defaults: UserDefaults = .standard
  ) {
    self.client = client
    self.folder = folder
    self.identities = identities
    self.keys = keys
    self.now = now
    self.defaults = defaults
  }

  private var workspace: Workspace? {
    if case .open(let workspace) = client.phase { workspace } else { nil }
  }

  /// The key that opens the envelopes. It is made here if the owner never allowed notices, which use it too.
  private func own() throws -> (key: any PushKey, device: DeviceId) {
    guard let identity = try identities.identity(), identity.isBound else {
      throw ShareError.notPaired
    }
    return (
      try keys.pushKey(identity.keys) ?? keys.makePushKey(identity.keys), identity.deviceId
    )
  }

  /// Reads what waits. Nothing is read while the app is locked.
  func look() async {
    if isSending {
      looksAgain = true
      return
    }
    guard let workspace, let outbox = folder?.outbox, !isLooking, let own = try? own()
    else { return }
    (isLooking, decided) = (true, [])
    defer { isLooking = false }
    // From here on the share menu knows where to seal to, and no more than that.
    try? folder?.write(ShareAddress(key: own.key.publicKey, device: own.device))
    outbox.dropUnfinished(before: now().addingTimeInterval(-Self.unfinished))
    var (found, old, lost): ([ShareEnvelope], Int, Int) = ([], 0, 0)
    for id in outbox.waiting {
      do {
        // The app ended after this was given to the outbox of the talks and before it went from here.
        if try await workspace.knows(message: id) {
          try outbox.remove(id)
          continue
        }
        let envelope = try outbox.open(id, with: own.key, on: own.device)
        if envelope.isTooOld(at: now()) {
          try outbox.remove(id)
          old += 1
        } else {
          found.append(envelope)
        }
      } catch ShareError.unreadable {
        if (try? outbox.remove(id)) != nil { lost += 1 }
      } catch {
        // The phone was locked meanwhile. It stays for the next time.
      }
    }
    let known = await client.bots()
    // It may have been locked during the reading, and then nothing of this is shown.
    guard self.workspace === workspace else { return }
    bots = known
    if let gone = Self.gone(old: old, lost: lost) { note = gone }
    // What is being sent stays in front of the owner until it is known whether it went.
    if isSending {
      looksAgain = true
      return
    }
    let still = Set(outbox.waiting).subtracting(decided)
    let inOrder = found.filter { still.contains($0.id) }.sorted { $0.createdAt < $1.createdAt }
    waiting = inOrder.filter { $0.vault == nil }
    // What the owner is looking at stays in front of them.
    if !waiting.contains(where: { $0.id == shown?.id }) { (shown, asks) = (waiting.first, []) }
    for envelope in inOrder {
      guard let space = envelope.vault, self.workspace === workspace else { continue }
      await keep(envelope, in: space, workspace, outbox, own)
    }
  }

  /// Puts one into the vault, thing by thing, and takes the envelope away once all of it is there. While the Mac is out of
  /// reach it stays sealed, and the next unlock tries again.
  private func keep(
    _ envelope: ShareEnvelope, in space: Slug, _ workspace: Workspace, _ outbox: ShareOutbox,
    _ own: (key: any PushKey, device: DeviceId)
  ) async {
    var things: [@Sendable () async throws -> HandedOver.Thing] = []
    let words = envelope.plainWords
    if !words.isEmpty { things.append { .words(words) } }
    for case .file(let name, let type, let path) in envelope.items {
      things.append {
        let data = try await Self.file(path, of: envelope.id, in: outbox, own)
        return .file(PickedFile(data: data, name: name, type: UTType(mimeType: type) ?? .data))
      }
    }
    var unread: [String] = []
    for thing in things.dropFirst(done[envelope.id] ?? 0) {
      do {
        let its = try await HandedOver.keep(try await thing(), space: space, in: workspace.secrets)
        // The app may have been locked meanwhile, and then nothing of this is shown.
        if self.workspace === workspace { kept.append(its) }
      } catch let error as HandedOver.NothingRead {
        unread.append(error.name)
      } catch DaemonError.refused(let body)
        where [.invalidArgument, .tooLarge, .unsupported].contains(body.code)
      {
        note = "Something you shared is not in your vault. \(body.message)"
      } catch ShareError.unreadable {
        note = Self.gone(old: 0, lost: 1)
      } catch {
        if self.workspace === workspace {
          note = "What you shared for the vault waits here, locked, until your Mac can be reached."
        }
        return
      }
      done[envelope.id, default: 0] += 1
    }
    if let first = unread.first {
      note =
        "Nothing could be read in “\(first)”, so it is not in your vault. Try a sharper picture."
    }
    remove(envelope.id)
    done[envelope.id] = nil
  }

  func keptIsRead() { kept = [] }

  static func gone(old: Int, lost: Int) -> String? {
    var words: [String] = []
    if old > 0 {
      words.append(
        old == 1
          ? "Something you shared waited for two days and was deleted. It was not sent."
          : "\(old) things you shared waited for two days and were deleted. They were not sent.")
    }
    if lost > 0 {
      words.append("Something you shared could not be opened any more. Please share it again.")
    }
    return words.isEmpty ? nil : words.joined(separator: " ")
  }

  /// The app was locked or unpaired. Nothing of what was shared stays in sight or in memory.
  func close() { (shown, waiting, bots, note, asks, kept) = (nil, [], [], nil, [], []) }

  /// It comes again the next time the app is opened.
  func later() {
    guard !isSending else { return }
    note = nil
    next()
  }

  func delete() {
    guard let shown, !isSending else { return }
    note = nil
    remove(shown.id)
    next()
  }

  /// "Delete all": everything that was shared, also what is not finished.
  func forgetAll() {
    guard let folder, !isSending else { return }
    do { try folder.outbox.clear() } catch { note = "Not all of it could be deleted. Try again." }
    (shown, waiting, asks) = (nil, [], [])
  }

  var others: Int { max(0, waiting.count - 1) }

  private func remove(_ id: UUID) {
    do { try folder?.outbox.remove(id) } catch { note = "It could not be deleted. Try again." }
  }

  private func next() {
    if let shown { decided.insert(shown.id) }
    waiting.removeAll { $0.id == shown?.id }
    (shown, asks) = (waiting.first, [])
  }

  /// The tap. The message is in the outbox of the talks before the envelope goes, and both have the same id, so it
  /// becomes one message wherever the app ends. Where there is something to know first, this only asks, and nothing has
  /// left the phone.
  func send(to bot: Slug, in space: Slug) async {
    await give(to: bot, in: space)
    guard looksAgain, !isSending else { return }
    looksAgain = false
    await look()
  }

  private func give(to bot: Slug, in space: Slug) async {
    guard let envelope = shown, let workspace, let folder, !isSending else { return }
    guard !envelope.isTooOld(at: now()) else {
      delete()
      note = note ?? Self.gone(old: 1, lost: 0)
      return
    }
    (isSending, note) = (true, nil)
    var files: [Sha256] = []
    do {
      let own = try own()
      var blocks = envelope.words
      var doubts: Set<Doubt> = []
      var tells = false
      for case .file(let name, let type, let path) in envelope.items {
        let data = try await Self.file(path, of: envelope.id, in: folder.outbox, own)
        let file = try await workspace.attachShared(data, name: name, mediaType: type)
        files.append(file.block.blob)
        blocks.append(.attachment(file.block))
        if file.isTelling { tells = true }
        if file.isPicture, !defaults.bool(forKey: PhotoWarning.confirmed) { doubts.insert(.photo) }
      }
      // It may have been locked meanwhile, and then the owner was asked nothing.
      guard shown?.id == envelope.id else {
        isSending = false
        return await workspace.forget(files)
      }
      guard doubts.isSubset(of: asks) else {
        (isSending, asks) = (false, doubts)
        return await workspace.forget(files)
      }
      if tells { note = Self.tells }
      if doubts.contains(.photo) { defaults.set(true, forKey: PhotoWarning.confirmed) }
      let thread =
        try await workspace.knows(message: envelope.id)
        ? nil : workspace.share(blocks, with: bot, in: space, id: envelope.id, pin: pin)
      let isKept = try await workspace.knows(message: envelope.id)
      isSending = false
      guard isKept else {
        await workspace.forget(files)
        note = "Your Mac cannot be reached now. This stays here until you send it."
        return
      }
      remove(envelope.id)
      next()
      if shown == nil, let thread { client.destination = .thread(thread) }
    } catch {
      isSending = false
      await workspace.forget(files)
      note =
        if case WorkspaceError.notOpened = error {
          "Not sent. You can try again or choose Later."
        } else if case WorkspaceError.messageTooLong = error {
          "This is too long for one message. It was not sent."
        } else {
          "This did not work. It stays here until you send it."
        }
    }
  }

  @concurrent private nonisolated static func file(
    _ path: String, of id: UUID, in outbox: ShareOutbox, _ own: (key: any PushKey, device: DeviceId)
  ) async throws -> Data {
    try outbox.file(path, of: id, with: own.key, on: own.device)
  }

  /// Words for which there is no talk yet, as Siri took them without a connection. False: they could not be kept.
  func keep(_ words: String, quoted: String?, for bot: Slug?) -> Bool {
    guard let outbox = folder?.outbox, let own = try? own(),
      let writer = try? outbox.begin(to: own.key.publicKey, on: own.device)
    else { return false }
    do {
      if let quoted, !quoted.isEmpty { try writer.add(quoted) }
      try writer.finish(comment: words, bot: bot, at: now())
      return true
    } catch {
      writer.discard()
      return false
    }
  }
}

extension ShareEnvelope {
  /// All that was written and shared as words, for the vault. There nobody has to tell apart whose words they are.
  var plainWords: String {
    let shared = items.compactMap { item -> String? in
      switch item {
      case .text(let text): text
      case .link(let link): link.absoluteString
      case .file: nil
      }
    }
    return ([comment] + shared).filter { !$0.isEmpty }.joined(separator: "\n")
  }

  /// Only the comment is an order of the owner. A shared address goes as one that was pasted and shared words as quoted
  /// ones: the daemon takes both as text from outside. The files follow these.
  var words: [MessageBlock] {
    let own = comment.isEmpty ? [] : [TextBlock(text: comment, inputKind: .typed)]
    let shared = items.compactMap { item -> TextBlock? in
      switch item {
      case .text(let text): TextBlock(text: text, inputKind: .quoted)
      case .link(let link): TextBlock(text: link.absoluteString, inputKind: .pasted)
      case .file: nil
      }
    }
    return (own + shared).map(MessageBlock.text)
  }
}
