import Foundation
import Look
import Observation
import XinuCards
import XinuProtocol
import XinuSync

/// What a bot may send by itself, at the most. What the owner asked for and what needs a yes always comes.
enum Attention: String, CaseIterable, Sendable {
  case row, card, notify

  var words: String {
    switch self {
    case .row: "a line in its talk"
    case .card: "a card"
    case .notify: "a notice on your devices"
    }
  }
}

/// One bot while the owner changes who it is: its settings, how long its texts are, its model, and its end.
@MainActor @Observable
final class BotEditor {
  struct Text: Identifiable, Equatable {
    let path: String
    let title: String
    let line: String
    var id: String { path }
  }
  enum End: Equatable {
    case archived
    case removed(shared: Int)
  }

  let bot: Slug
  let settings: HomeFileModel
  private(set) var detail: BotDetail?
  private(set) var model: ModelChoice?
  /// The agents there are, and the one that the bot works with.
  private(set) var models: ModelPickerAnswer?
  private(set) var texts: [Text] = []
  private(set) var end: End?
  private(set) var isBusy = false
  @ObservationIgnored private let workspace: Workspace
  @ObservationIgnored private let stage: Stage

  init(_ bot: Slug, workspace: Workspace, stage: Stage) {
    self.bot = bot
    self.workspace = workspace
    self.stage = stage
    settings = HomeFileModel(HomePath.settings(bot), workspace: workspace, stage: stage)
  }

  /// The name that the file has, also while the owner writes another one.
  var name: String { detail?.bot.name ?? Words.space(bot) }
  /// The one that is there for everything stays.
  var canEnd: Bool { detail.map { !$0.rights.primary } ?? false }

  func read() async {
    // A bot that is gone has no page, and one that was put away here has said so.
    guard end == nil else { return }
    await settings.read()
    if let new = try? await workspace.bot(bot) { detail = new }
    if let new = try? await workspace.model(of: bot) { model = new }
    if let new = try? await workspace.modelPicker(PickerPlace.bot(bot).query) { models = new }
    if let spaces = detail?.rights.spaces { await count(in: spaces) }
  }

  private func count(in spaces: [Slug]) async {
    var texts: [Text] = []
    let paths =
      [(HomePath.soul(bot), "How it is")]
      + spaces.map {
        (
          HomePath.memory(bot, $0),
          spaces.count == 1
            ? "What it keeps in mind" : "What it keeps in mind for \(Words.space($0))"
        )
      }
    for (path, title) in paths {
      guard let file = try? await workspace.homeFile(path) else { return }
      texts.append(
        Text(
          path: path, title: title,
          line: file.text.isEmpty
            ? "Nothing yet" : HomeWords.count(file.text.unicodeScalars.count, of: file.cap)))
    }
    self.texts = texts
  }

  // MARK: Its settings

  var picture: Sha256? {
    get {
      guard case .string(let digest)? = settings.value("look", "picture") else { return nil }
      return digest
    }
    set {
      // The picker assigns a verified preview, or the digest that stood here before. Keep the original YAML on
      // reselection.
      settings.setNeedsResave(newValue != nil)
      guard newValue != picture else { return }
      settings.set(["look", "picture"], to: newValue.map(JSONValue.string))
    }
  }

  var face: BotFace {
    func field(_ key: String) -> String? {
      if case .string(let value)? = settings.value("look", key) { value } else { nil }
    }
    let look = detail?.bot.look
    return BotFace(
      slug: bot, name: name, shape: field("shape") ?? look?.shape,
      colour: field("colour") ?? look?.colour, picture: picture,
      small: picture == look?.picture ? look?.small : nil)
  }

  var attention: Attention {
    guard case .string(let word)? = settings.value("attention", "most") else { return .notify }
    return Attention(rawValue: word) ?? .notify
  }

  func set(_ most: Attention) {
    settings.set(["attention", "most"], to: .string(most.rawValue))
  }

  func text(_ name: String) -> String {
    if case .string(let text)? = settings.value(name) { text } else { "" }
  }

  /// One line, as long as the daemon takes it.
  func set(_ name: String, _ text: String) {
    let line = text.replacing("\n", with: " ")
    settings.set([name], to: .string(String(line.prefix(Self.most[name] ?? 100))))
  }

  /// As in `daemon/src/bots/bot-file.ts`.
  private static let most = ["name": 40, "role": 100]
  var hasName: Bool { !text("name").trimmingCharacters(in: .whitespaces).isEmpty }

  // MARK: Its model

  var agent: AgentWish? { models?.agent.map { AgentWish($0) } }

  func take(_ agent: AgentWish) async {
    guard agent != self.agent else { return }
    await act { try await self.workspace.keep(self.bot, to: agent) }
  }

  func takeStronger() async {
    guard let stronger = model?.stronger else { return }
    await act { try await self.workspace.choose(stronger, for: self.bot) }
  }

  func takeUsual() async { await act { try await self.workspace.choose(nil, for: self.bot) } }

  // MARK: Its end

  func archive() async {
    await act {
      try await self.workspace.archive(self.bot, true)
      self.end = .archived
    }
  }

  func bringBack() async {
    await act {
      try await self.workspace.archive(self.bot, false)
      self.end = nil
    }
  }

  func remove(keepKnowledge: Bool) async {
    await act {
      let gone = try await self.workspace.remove(self.bot, keepKnowledge: keepKnowledge)
      self.end = .removed(shared: gone.shared)
    }
  }

  private func act(_ work: () async throws -> Void) async {
    guard !isBusy else { return }
    isBusy = true
    do { try await work() } catch { stage.problem = Words.problem(error) }
    isBusy = false
    await read()
  }
}

/// How many things a removal leaves without their bot, in one sentence.
enum BotEditWords {
  static func left(_ counts: BotDetail.Counts) -> String {
    let parts = [
      many(counts.facts, "thing it knows", "things it knows"),
      many(counts.automations, "automation", "automations"),
      many(counts.threads, "talk", "talks"),
    ]
    return "It has \(parts.formatted(.list(type: .and).locale(Locale(identifier: "en"))))."
  }

  private static func many(_ count: Int, _ one: String, _ more: String) -> String {
    count == 0 ? "no \(more)" : count == 1 ? "1 \(one)" : "\(count.formatted()) \(more)"
  }

  /// Said before anything is chosen.
  static func dearer(_ stronger: ModelChoice.Stronger) -> String {
    let name = ModelName.words(stronger.model)
    guard stronger.extraDayMicro > 0 else {
      return "\(name) would cost no more on a day like the last ones."
    }
    return
      "\(name) would cost about \(Money.words(stronger.extraDayMicro)) more on a day like the last ones."
  }

  static func shared(_ count: Int) -> String {
    switch count {
    case 0: "None of what it knew went to another bot."
    case 1: "1 thing that it knew is there for your other bots."
    default: "\(count.formatted()) things that it knew are there for your other bots."
    }
  }
}
