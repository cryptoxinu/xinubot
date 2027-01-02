import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What another app hands to the quick question.
public enum QuickArrival: Sendable {
  /// Words that the owner picked there. They stand in quotation marks and are nobody's order.
  case words(String)
  case files([PickedItem])

  public static func files(at urls: [URL]) -> Self {
    .files(urls.filter(\.isFileURL).map { PickedItem(url: $0) })
  }
}

/// The quick question of the Mac: whom it asks and in which space, what stands in it, and the answer to the last one.
@MainActor @Observable
public final class QuickAsk {
  let workspace: Workspace
  let stage: Stage
  let roster: RosterModel

  /// The one in the panel first. The others wait until the owner takes them up again.
  private(set) var questions: [QuickQuestion] = []
  /// Of the question in the panel: its words and files, and the question about photos before the first of them goes.
  private(set) var draft: ThreadModel?
  /// The talk that the last question became.
  private(set) var answer: ThreadModel?
  private(set) var isSending = false
  /// One of the two choices is open.
  var choosing: Choice?
  /// Each asks for the keyboard.
  private(set) var calls = 0

  enum Choice { case bot, space }

  @ObservationIgnored private var loading: Task<Void, Never>?
  @ObservationIgnored private var saving: Task<Void, Never>?

  init(workspace: Workspace, stage: Stage, roster: RosterModel) {
    (self.workspace, self.stage, self.roster) = (workspace, stage, roster)
  }

  var composer: ComposerState? { draft?.composer }
  var waiting: Int { max(0, questions.count - 1) }

  /// Brings back what stood in the panel. It is the one from the last time on this Mac, and never from another window.
  func load() async {
    let task = loading ?? Task { await read() }
    loading = task
    await task.value
  }

  private func read() async {
    let stored = (try? await workspace.store.quickQuestions().all) ?? []
    questions = stored.isEmpty ? [QuickQuestion()] : stored
    await show()
  }

  private func show() async {
    guard let first = questions.first, draft?.id != first.id else { return }
    let model = ThreadModel(first.id, workspace: workspace, catalog: stage.catalog)
    draft = model
    await model.composer.hydrate()
  }

  /// Gives the keyboard to the field.
  public func write() { calls += 1 }

  // MARK: Whom and where

  /// Until the owner chose one it is the bot that keeps the house.
  var bot: RosterModel.Entry? {
    questions.first?.bot.flatMap { roster.entry($0) } ?? roster.keeper
  }

  /// Nil until the owner chose one, and again when the bot that is shown is not in it.
  var space: Slug? {
    guard let question = questions.first, let bot, let space = question.space,
      question.bot == nil || question.bot == bot.id, bot.bot.spaces.contains(space)
    else { return nil }
    return space
  }

  func choose(bot slug: Slug) {
    guard let entry = roster.entry(slug) else { return }
    let kept = space.flatMap { entry.bot.spaces.contains($0) ? $0 : nil }
    aim(at: slug, in: kept)
    choosing = kept == nil ? .space : nil
    if kept != nil { write() }
  }

  func choose(space: Slug) {
    guard let bot, bot.bot.spaces.contains(space) else { return }
    aim(at: bot.id, in: space)
    choosing = nil
    write()
  }

  private func aim(at bot: Slug, in space: Slug?) {
    guard var question = questions.first else { return }
    if question.bot != bot || question.space != space { question.talk = nil }
    (question.bot, question.space) = (bot, space)
    questions[0] = question
    save()
  }

  // MARK: What comes in

  /// What comes from another app never lands in a space that was chosen for something else: then it begins a question of
  /// its own, without a space, and the one before is kept.
  func take(_ arrival: QuickArrival) async {
    await load()
    if composer?.holdsSend == true, space != nil { await begin(QuickQuestion(bot: bot?.id)) }
    answer = nil
    guard let composer else { return }
    switch arrival {
    case .words(let words):
      let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
      if !words.isEmpty { composer.quote(words) }
    case .files(let files): await composer.take(files)
    }
    write()
  }

  private func begin(_ question: QuickQuestion) async {
    questions.insert(question, at: 0)
    save()
    await show()
  }

  /// The one that was kept longest comes last. An empty one is not worth keeping.
  func showKept() async {
    guard waiting > 0 else { return }
    let first = questions.removeFirst()
    if composer?.holdsSend == true { questions.append(first) }
    answer = nil
    save()
    await show()
    write()
  }

  /// One after the other, so that an older list never takes the place of a newer one.
  private func save() {
    let (now, before, store) = (QuickQuestions(questions), saving, workspace.store)
    saving = Task {
      await before?.value
      try? await store.keep(now)
    }
  }

  // MARK: Send

  /// Return. Each one begins a talk of its own. Returns the words that went, or nil when nothing did.
  @discardableResult
  func send(confirming warning: PhotoWarning? = nil, withoutOpening: Bool = false) async -> String?
  {
    guard let draft, !isSending, draft.composer.canSend, let question = questions.first else {
      return nil
    }
    guard let bot, let space else {
      choosing = .space
      return nil
    }
    // The warning is answered here and in no second window.
    guard draft.maySendPhotos(newThread: false, confirming: warning) else { return nil }
    isSending = true
    defer { isSending = false }
    let composer = draft.composer
    let meant = composer.typed
    do {
      let talk = try await talk(for: question, with: bot.bot, in: space)
      // What was changed since the key was not meant by it. The next Return sends it to the same talk.
      guard composer.typed == meant,
        await composer.send(to: talk, checked: withoutOpening, pin: draft.pin)
      else {
        return nil
      }
      answer = ThreadModel(talk, workspace: workspace, catalog: stage.catalog)
      questions.removeAll { $0.id == question.id }
      // Another app may have brought a question to the front meanwhile.
      if questions.first == nil || draft === self.draft {
        questions.insert(QuickQuestion(bot: bot.id, space: space), at: 0)
      }
      save()
      await show()
      write()
      return meant.text
    } catch {
      composer.problem = Words.problem(error)
      return nil
    }
  }

  /// A try that failed after the talk was made goes on in that one, so that no empty talk stays behind.
  private func talk(
    for question: QuickQuestion, with bot: BotRecord, in space: Slug
  ) async throws -> ThreadId {
    if let talk = question.talk, question.bot == bot.slug, question.space == space { return talk }
    let talk = try await roster.newThread(with: bot, in: space)
    if let place = questions.firstIndex(where: { $0.id == question.id }) {
      (questions[place].bot, questions[place].space) = (bot.slug, space)
      questions[place].talk = talk
      save()
    }
    return talk
  }

  /// The owner reads on in the window.
  func leaveAnswer() { answer = nil }

  #if DEBUG
    public var fileNames: [String] { composer?.attachments.map(\.name) ?? [] }

    /// A test reads the store when everything is in it.
    func saved() async { await saving?.value }
  #endif
}
