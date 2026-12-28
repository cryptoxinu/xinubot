import Foundation
import Look
import Observation
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// What the owner writes in one talk and has not sent. The workspace has one for each talk, and every screen of the talk
/// shows that one. So what is read for a message ends up in it, also when the screen it was picked on is gone.
@MainActor @Observable
final class ComposerState {
  let id: ThreadId
  let workspace: Workspace

  var text = "" {
    didSet {
      if text != oldValue { edits += 1 }
      if text != oldValue, !isTakingOver { changed() }
    }
  }
  private(set) var ranges: [TextSpan] = []
  private(set) var attachments: [AttachmentBlock] = [] {
    didSet { if attachments != oldValue { edits += 1 } }
  }
  /// Grows with whatever comes into the field or goes from it, by hand or from another device.
  private(set) var edits = 0
  private(set) var other: UnsentText?
  var problem: String?
  /// The owner put away the question for their face, and nothing was sent. It is no fault, and there are ways on.
  private(set) var wasNotOpened = false
  /// The next message goes without a proof that the owner wrote it. The bot then asks before anything with weight.
  @ObservationIgnored var goesUnproved = false
  /// The app is being opened for what stands here, so a question for the PIN belongs over this screen.
  private(set) var isOpening = false
  /// The next message is a question beside the work of the talk. What works there does not read it and goes on.
  var isBeside = false {
    didSet {
      if isBeside != oldValue { edits += 1 }
      if isBeside != oldValue, !isTakingOver, !typed.isEmpty { changed() }
    }
  }
  /// Something secret is being typed for this message. Its words go with that or not at all, whatever asks to send them.
  var isLocked = false
  /// Some of the words were spoken on this device. The bot takes them like typed ones, and its answer may be read aloud.
  private(set) var isSpoken = false
  /// The task that is being changed. Its name goes in front of what is sent.
  private(set) var about: String? { didSet { if about != oldValue { edits += 1 } } }
  /// Files that are being read and copied, in the order they were picked.
  var readings: [PickedReading] = [] {
    didSet { if readings.count > oldValue.count { edits += 1 } }
  }
  /// By the digest of either of the two.
  var originals: [Sha256: PickedOriginal] = [:]
  /// What does not go with the message, said once for it.
  var leftOut: String?
  /// So many picked files never came: the phone was locked or the app ended while they were read. It stays until the
  /// owner picks again, sends without them or takes the rest away.
  var lost = 0

  /// By the file that is on its way: where it comes from, and the try that goes on.
  @ObservationIgnored var works: [PickedReading.ID: (item: PickedItem, work: Task<Void, Never>)] =
    [:]
  /// A file that takes longer than this no longer holds up the message.
  @ObservationIgnored var patience: @MainActor () async throws -> Void = {
    try await Task.sleep(for: .seconds(20))
  }
  @ObservationIgnored private var isTakingOver = false

  static func of(_ id: ThreadId, in workspace: Workspace) -> ComposerState {
    workspace.state(of: id) { ComposerState(id, workspace) }
  }

  private init(_ id: ThreadId, _ workspace: Workspace) {
    self.id = id
    self.workspace = workspace
    readComposer = { try await workspace.store.composer(id) }
  }

  // MARK: Following the store

  /// What came in while no screen showed the talk.
  func load() async {
    if isHydrated { await takeStored(isFirst: true) } else { await hydrate() }
  }

  func follow() async {
    for await _ in workspace.store.observeComposer(id) {
      guard await takeStored() else { return }
    }
  }

  /// A change that was announced may be older than the last key. What the store holds now decides. Returns false when
  /// the store is closed.
  @discardableResult
  private func takeStored(isFirst: Bool = false) async -> Bool {
    var composer: ComposerText
    var known: Int
    repeat {
      known = saves
      guard let answer = try? await readComposer() else { return false }
      composer = answer
      // A key that came and was saved while this was read is newer than the answer, which would take it away again.
    } while known != saves && !isBehind
    other = composer.other
    // While keys are on their way to the store it is behind the field. The last of them looks again.
    guard !isBehind else {
      hasNews = true
      return true
    }
    // What is typed here is newer than its own echo. Only another device's text or a sent one comes in.
    if isFirst || !composer.dirty,
      composer.text != typed || (!typed.isEmpty && composer.isBeside != isBeside)
    {
      show(composer.text, beside: composer.isBeside)
    }
    await learnOriginals()
    return true
  }

  /// What was typed here before comes back into the field first. Whoever was faster than that has both texts.
  func hydrate() async {
    guard !isHydrated, let stored = try? await workspace.store.composer(id), !isHydrated else {
      return
    }
    isHydrated = true
    other = stored.other
    lost = stored.awaited
    // With nothing left to send it is said this once.
    if lost > 0, stored.text.isEmpty { tellAwaited() }
    if typed.isEmpty {
      if !stored.text.isEmpty { show(stored.text, beside: stored.isBeside) }
    } else {
      showFirst(stored.text, beside: stored.isBeside)
    }
    await learnOriginals()
  }

  /// Which of the files have an original or a copy to choose, also after the talk or the app was left.
  private func learnOriginals() async {
    let names = attachments.map(\.blob).filter { originals[$0] == nil }
    guard !names.isEmpty, let known = try? await workspace.store.originals(of: names) else {
      return
    }
    originals.merge(known) { old, _ in old }
  }

  /// Puts earlier words before what is in the field.
  private func showFirst(_ earlier: UnsentText, beside: Bool) {
    // A merged draft must not send either side question to the running job.
    show(typed.after(earlier), beside: beside || (isBeside && holdsSend))
    changed()
  }
  /// Until then nothing is saved, for it would take the place of what is stored.
  @ObservationIgnored private var isHydrated = false

  /// Keystrokes and sent messages on their way to the store.
  @ObservationIgnored private var saving = 0
  @ObservationIgnored private var saves = 0
  /// A test holds the answer back.
  @ObservationIgnored var readComposer: () async throws -> ComposerText
  @ObservationIgnored private var lastSave: Task<Void, Never>?
  private var isBehind: Bool { saving > 0 }
  /// The store told of a change while it was behind.
  @ObservationIgnored private var hasNews = false

  /// One after the other, so the store sees a tap on Send between the keys before and after it.
  @discardableResult
  private func save<Answer: Sendable>(
    _ work: @escaping @MainActor (Workspace) async throws -> Answer
  ) -> Task<Answer, any Error> {
    saving += 1
    saves += 1
    let task = Task { [workspace, lastSave] in
      defer {
        saving -= 1
        if hasNews, !isBehind {
          hasNews = false
          Task { await takeStored() }
        }
      }
      await lastSave?.value
      return try await work(workspace)
    }
    lastSave = Task { _ = await task.result }
    return task
  }

  private func show(_ unsent: UnsentText, beside: Bool = false) {
    isTakingOver = true
    text = unsent.text
    isBeside = beside
    isTakingOver = false
    ranges = unsent.ranges
    attachments = unsent.attachments
    if text.isEmpty { isSpoken = false }
  }

  // MARK: Typing

  func edited(_ change: TextChange) { ranges = Composition.apply(change, to: ranges) }

  /// The words of a turn by voice, behind what is in the field now.
  func add(spoken words: String) {
    let gap = text.isEmpty || text.last?.isWhitespace == true ? "" : " "
    text += gap + words
    isSpoken = true
  }

  private func changed() {
    problem = nil
    (wasNotOpened, goesUnproved) = (false, false)
    if text.isEmpty { isSpoken = false }
    guard isHydrated else { return }
    let unsent = typed
    save { [id, isBeside] in await $0.ownerState.type(unsent, in: id, beside: isBeside) }
    if unsent.isEmpty { forgetLost() }
  }

  /// The store knows how many files are read for this text, for the case that the app ends before they are here.
  func tellAwaited() {
    let count = readings.count
    save { [id] in try? await $0.store.expect(count, in: id) }
  }

  func forgetLost() {
    guard lost > 0 else { return }
    lost = 0
    tellAwaited()
  }

  func quote(_ words: String) {
    let lead = text.isEmpty ? "" : "\n"
    let start = text.utf16.count + lead.utf16.count
    let quoted = "“\(words)”"
    ranges.append(TextSpan(start: start, end: start + quoted.utf16.count, kind: .quoted))
    text += lead + quoted + "\n"
  }

  /// What a screen left for the field. What is written there already stays.
  func take(_ wish: Wish) {
    about = wish.about
    if !wish.words.isEmpty, !text.hasPrefix(wish.words) {
      ranges = Composition.moved(ranges, by: wish.words)
      text = wish.words + text
    }
  }
  func dropAbout() { about = nil }

  func replaceFiles(_ files: [AttachmentBlock]) {
    attachments = files
    changed()
  }

  /// To what is unsent now, whatever was written or sent since the file was picked.
  func add(_ file: AttachmentBlock) async throws {
    // Without what stands in the store nothing can be added to it.
    guard isHydrated else { throw PickedItem.Unreadable() }
    problem = nil
    attachments.append(file)
    try await save { [id, isBeside] in
      try await $0.ownerState.add(file, in: id, beside: isBeside)
    }.value
  }

  /// When the store has what was typed until now.
  func afterSaving(_ work: @escaping @MainActor (Workspace) async -> Void) {
    save { await work($0) }
  }

  func settle(useOther: Bool) {
    let taken = other
    other = nil
    if useOther, let taken {
      show(taken)
      isSpoken = false
    }
    Task { await workspace.ownerState.settle(id, useOther: useOther) }
  }

  /// What stands in the field now.
  var typed: UnsentText { UnsentText(text: text, ranges: ranges, attachments: attachments) }
  var canSend: Bool { !isLocked && attaching == 0 && typed.hasWords }
  /// There is something to send, or soon will be.
  var holdsSend: Bool { typed.hasWords || attaching > 0 }

  /// The blocks of what is typed, or nil when there is nothing.
  private func blocks() -> [MessageBlock]? {
    guard canSend else { return nil }
    let (typed, typedSpans) = Composition.trimmed(text, ranges)
    let (words, spans) = Composition.addressed(typed, typedSpans, to: about)
    var blocks: [MessageBlock] = attachments.map(MessageBlock.attachment)
    if !words.isEmpty {
      blocks.append(
        .text(
          TextBlock(
            text: words, inputKind: isSpoken ? .spoken : .typed,
            ranges: spans.isEmpty ? nil : spans)))
    }
    return blocks
  }

  /// A try-out has no vault, so nothing secret can be typed there.
  var takesSecrets: Bool { !workspace.isTryOut }

  /// What was typed under the lock, behind the words of the field. Neither the store nor the outbox ever has it.
  func say(secret: String) async throws {
    let before = text
    try await workspace.secrets.say(
      before: before.isEmpty ? "" : before + " ", secret: secret, after: "", in: id)
    guard text == before else { return }
    ranges = []
    text = ""
  }

  // MARK: The open app

  /// Whether the message may leave now. It asks for the face or the finger only where there is a lock that has closed.
  func isOpen(for blocks: [MessageBlock]) async -> Bool {
    wasNotOpened = false
    guard !goesUnproved else {
      goesUnproved = false
      return true
    }
    isOpening = true
    defer { isOpening = false }
    do { try await workspace.ready(for: blocks) } catch {
      wasNotOpened = true
      return false
    }
    return true
  }

  func openWithPin() async -> Bool {
    isOpening = true
    defer { isOpening = false }
    return await workspace.openWithPin()
  }

  /// For a message that waits in this talk already.
  func openAgain() async {
    isOpening = true
    defer { isOpening = false }
    await workspace.openAgain()
  }

  /// Whether it is kept to be sent.
  @discardableResult
  func send(to thread: ThreadId? = nil) async -> Bool {
    let (seen, task, beside) = (typed, about, isBeside)
    await hydrate()
    // Words or files from before came into the field just now. The owner has not seen them with these.
    let kept = typed
    guard kept == seen, about == task, isBeside == beside, let blocks = blocks() else {
      return false
    }
    // Before the field is emptied: the words of somebody who does not want to be looked at now stay where they are.
    guard await isOpen(for: blocks) else { return false }
    // A second tap waited for the same look, and the first one has sent it.
    guard typed == seen, about == task, isBeside == beside else { return false }
    let (note, spoken) = (leftOut, isSpoken)
    let aside = beside && thread == nil
    about = nil
    show(UnsentText(text: "", ranges: [], attachments: []))
    leftOut = nil
    do {
      try await save { [id] in
        try await $0.send(blocks, in: thread ?? id, typed: kept, from: id, beside: aside)
      }.value
      forgetFiles(kept.attachments)
      forgetLost()
      return true
    } catch {
      (leftOut, about) = (note, task)
      showFirst(kept, beside: beside)
      isSpoken = isSpoken || spoken
      problem = Words.problem(error)
      return false
    }
  }

  /// The message comes back into the composer, before what is there now. One that has begun to leave stays where it is.
  func takeBack(_ item: OutboxItem) async {
    await hydrate()
    guard isHydrated else { return }
    guard item.files.count + attachments.count + readings.count <= Self.mostFiles else {
      problem = "One message takes \(Self.mostFiles) files at most."
      return
    }
    do {
      // The store does the same in one step with taking the message out, after the last key.
      let isBack = try await save { [id] in try await $0.outbox.takeBack(item.id, into: id) }.value
      guard isBack else { return }
      showFirst(item.unsent, beside: item.isBeside)
    } catch { problem = Words.problem(error) }
  }
}
