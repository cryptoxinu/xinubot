import Foundation
import Look
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// From a link or a file to a bot that answers. The Mac reads what came, the owner sees all of it and signs, and only then
/// is anything there.
@MainActor @Observable
final class SharedBotModel {
  struct Wish: Equatable {
    var name = ""
    var spaces: [Slug] = ["personal"]
  }

  private(set) var offer: SharedBotPreviewAnswer?
  private(set) var isReading = false
  private(set) var isBusy = false
  private(set) var problem: String?
  /// A name that no bot has, when the one of the owner is taken.
  private(set) var freeName: String?
  var wish = Wish() { didSet { if wish != oldValue { (problem, freeName) = (nil, nil) } } }

  /// What was read last. The same goes to the Mac again when the owner adds it.
  @ObservationIgnored private var text: String?
  @ObservationIgnored private var asked: (wish: Wish, answer: NewBotAnswer)?
  /// What the page was opened with, until it is read.
  @ObservationIgnored private var source: SharedBotSource?
  @ObservationIgnored private let workspace: Workspace

  init(_ source: SharedBotSource?, _ workspace: Workspace) {
    (self.source, self.workspace) = (source, workspace)
  }

  /// Whether something came that the Mac has not read yet.
  var waits: Bool { offer == nil && problem == nil && (text != nil || source != nil) }

  // MARK: What came

  /// With each connection: what the page was opened with, or what the Mac could not be asked about before.
  func start() async {
    guard offer == nil, !isReading else { return }
    if let text { return await take(text) }
    if let source {
      self.source = nil
      await take(source)
    }
  }

  func take(_ source: SharedBotSource) async {
    guard !isReading, !isBusy else { return }
    isReading = true
    do {
      let text = try await source.text()
      isReading = false
      await take(text)
    } catch {
      isReading = false
      problem = SharedBotWords.problem(error)
    }
  }

  func take(_ text: String) async {
    guard !isReading, !isBusy else { return }
    (self.text, source, offer, asked) = (text, nil, nil, nil)
    (problem, freeName) = (nil, nil)
    isReading = true
    defer { isReading = false }
    do {
      let found = try await workspace.preview(sharedBot: text)
      wish.name = found.bot.name
      offer = found
    } catch is CancellationError {} catch {
      // What the Mac refused stays refused. What it did not hear of is asked again when it is back.
      if case DaemonError.refused = error { self.text = nil }
      problem = SharedBotWords.problem(error)
    }
  }

  /// Back to the page where another one can be chosen.
  func forget() {
    guard !isBusy else { return }
    (text, offer, asked) = (nil, nil, nil)
    (problem, freeName) = (nil, nil)
  }

  // MARK: The way to the bot

  var name: String { wish.name.trimmingCharacters(in: .whitespacesAndNewlines) }
  // Counted as the Mac counts.
  var nameIsTooLong: Bool { name.unicodeScalars.count > Self.longestName }
  var canAdd: Bool {
    offer != nil && !isBusy && !isReading && !name.isEmpty && !nameIsTooLong && freeName == nil
  }
  static let longestName = 40

  /// What the owner has to sign, or nil when the Mac did not take it.
  func ask() async -> OwnerBody? {
    guard canAdd, let text, let offer else { return nil }
    let wish = wish
    // The same wish again: what waits is signed, and nothing is asked twice.
    if let asked, asked.wish == wish { return asked.answer.proposal.yes }
    isBusy = true
    defer { isBusy = false }
    problem = nil
    do {
      // Its own name may get a number when it is taken. One that the owner wrote stays as it is, or is refused.
      let answer = try await workspace.ask(
        forSharedBot: text, name: name == offer.bot.name ? nil : name, spaces: wish.spaces)
      asked = (wish, answer)
      return answer.proposal.yes
    } catch is CancellationError { return nil } catch {
      refused(error)
      return nil
    }
  }

  private func refused(_ error: any Error) {
    if case DaemonError.refused(let body) = error {
      if body.details?["reason"] == .string("name_in_use") {
        problem = "You have a bot with this name, or with one that looks like it."
        if case .string(let free)? = body.details?["proposed"] { freeName = free }
        return
      }
      if body.details?["field"] == .string("name") {
        problem = "This name does not work. Try one with plain letters."
        return
      }
    }
    problem = SharedBotWords.problem(error)
  }

  /// After the signing sheet has closed: where the new bot is, or nil when it was not added.
  func finish() async -> Place? {
    guard let (wish, answer) = asked, !isBusy else { return nil }
    isBusy = true
    defer { isBusy = false }
    do {
      let now: BotsAnswer = try await workspace.load("/bots")
      if now.bots.contains(where: { $0.slug == answer.slug }) {
        asked = nil
        return await NewBotModel.place(of: answer.slug, in: wish.spaces, workspace)
      }
      // One that was answered elsewhere cannot be signed any more. The next try asks anew.
      if try await workspace.suggestion(answer.proposal.id) == nil { asked = nil }
      problem = "Not added yet. \(name) is added as soon as your signature counts."
    } catch is CancellationError {} catch {
      problem = "Your Mac did not say whether \(name) was added. If it was, it is in your list."
    }
    return nil
  }
}
