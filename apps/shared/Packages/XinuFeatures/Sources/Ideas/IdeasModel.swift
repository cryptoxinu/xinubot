import Foundation
import Observation
import XinuCards
import XinuProtocol
import XinuStore

/// What a bot could do by itself, as the Mac offers it now: pick one, fill two blanks, try it, switch it on.
@MainActor @Observable
final class IdeasModel {
  /// What the owner has put into the two blanks of one idea.
  struct Blanks: Equatable {
    /// The time of day, or the day, whichever is asked.
    var date: Date
    /// 0 is Sunday.
    var day: Int
    var choice: String
    var about: String

    init(_ idea: ReadyAutomation, now: Date, calendar: Calendar = .current) {
      let usual = idea.when.usual ?? ""
      let clock = usual.split(separator: ":").compactMap { Int($0) }
      date =
        if idea.when.kind == .date {
          calendar.date(byAdding: .day, value: 7, to: now) ?? now
        } else if idea.when.kind == .choice {
          now
        } else {
          calendar.date(
            bySettingHour: clock.first ?? 9, minute: clock.count > 1 ? clock[1] : 0, second: 0,
            of: now) ?? now
        }
      day = idea.when.day ?? 0
      choice = usual
      about = ""
    }

    /// The first blank as the Mac reads it.
    @MainActor func at(_ kind: ReadyWhen.Kind, zone: TimeZone = .current) -> String {
      let local = ReminderScreen.local(date, in: zone)
      return switch kind {
      case .date: String(local.prefix(10))
      case .choice: choice
      case .time, .week, .unknown: String(local.suffix(5))
      }
    }
  }

  /// Where to go when the sheet of the idea has closed, since nothing else can open over it.
  private enum Next {
    case sign(AutomationRef)
    case talk(ThreadId, bot: Slug, words: String)
  }

  private(set) var ideas: [ReadyAutomation] = []
  private(set) var isLoaded = false
  private(set) var problem: String?
  private(set) var isBusy = false
  /// What a try has shown, or that it is on, by the idea.
  private(set) var said: [Slug: String] = [:]
  private(set) var refused: [Slug: String] = [:]
  private var blanks: [Slug: Blanks] = [:]
  private(set) var place: (bot: Slug, space: Slug)?
  @ObservationIgnored private var next: Next?
  @ObservationIgnored private let bot: Slug?
  @ObservationIgnored private let stage: Stage
  @ObservationIgnored private let clock: () -> Date

  /// Without a bot: the one that is there for everything.
  init(bot: Slug?, stage: Stage, now: @escaping () -> Date = { .now }) {
    self.bot = bot
    self.stage = stage
    clock = now
  }

  func idea(_ id: Slug) -> ReadyAutomation? { ideas.first { $0.id == id } }

  func load() async {
    do {
      let path = "/automations/ready" + (bot.map { "?bot=\($0)" } ?? "")
      let answer = try JSONDecoder().decode(
        ReadyAnswer.self, from: await stage.host.read(path))
      guard bot == nil || bot == answer.bot else {
        problem = "These ideas belong to a different bot."
        return
      }
      if let place, place.bot != answer.bot || place.space != answer.space {
        blanks.removeAll()
        said.removeAll()
        refused.removeAll()
      }
      place = (answer.bot, answer.space)
      ideas = answer.ready.filter(Self.canBeFilled)
      (problem, isLoaded) = (nil, true)
    } catch is CancellationError {} catch {
      problem = Words.problem(error)
    }
  }

  /// One that a newer Mac asks in a way that this app cannot is left out whole.
  private static func canBeFilled(_ idea: ReadyAutomation) -> Bool {
    if case .unknown = idea.when.kind { return false }
    if case .unknown? = idea.about?.kind { return false }
    return true
  }

  // MARK: The blanks

  subscript(idea: ReadyAutomation) -> Blanks {
    get { blanks[idea.id] ?? Blanks(idea, now: clock()) }
    set {
      blanks[idea.id] = newValue
      // What was shown was for other words.
      said[idea.id] = nil
      refused[idea.id] = nil
    }
  }

  func isFilled(_ idea: ReadyAutomation) -> Bool {
    guard let field = idea.about else { return true }
    let value = about(of: idea)
    return value.count <= 200 && (field.usual != nil || !value.isEmpty)
  }

  private func about(of idea: ReadyAutomation) -> String {
    self[idea].about.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  // MARK: Acts

  /// Shows what would come. What a bot has to think about becomes words in a new talk, and the owner sends them.
  /// Returns whether the sheet is over.
  func tryOut(_ idea: ReadyAutomation) async -> Bool {
    guard let place, let done = await ask(idea, "try") else { return false }
    guard let words = done.message else {
      said[idea.id] = done.shown
      return false
    }
    let made = await now(
      idea, "POST /threads", ["bot": .string(place.bot), "space": .string(place.space)])
    guard let made else { return false }
    guard case .object(let answer) = made, case .object(let thread)? = answer["thread"],
      case .string(let id)? = thread["id"], thread["bot"] == .string(place.bot),
      thread["space"] == .string(place.space)
    else {
      refused[idea.id] = "Couldn’t open a chat here. Try again."
      return false
    }
    next = .talk(id, bot: place.bot, words: words)
    return true
  }

  /// What needs a signature gets its sheet; the rest is on at once.
  func switchOn(_ idea: ReadyAutomation) async -> Bool {
    guard let done = await ask(idea, "on") else { return false }
    if let sheet = done.sheet {
      guard sheet.ref.bot == place?.bot else {
        refused[idea.id] = "This request belongs to a different bot."
        return false
      }
      next = .sign(sheet.ref)
      return true
    }
    said[idea.id] = done.line
    await load()
    return false
  }

  func turnOff(_ idea: ReadyAutomation) async {
    guard let on = idea.on, let place else { return }
    let route = "POST /automations/\(place.bot)/\(on.slug)/state"
    guard await now(idea, route, ["state": .string("disable")]) != nil else { return }
    said[idea.id] = nil
    await load()
  }

  /// The sheet of the idea has closed.
  func goOn() async {
    let next = next
    self.next = nil
    switch next {
    case .sign(let ref):
      let body = OwnerAutomation(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", purpose: .enable, items: [ref])
      await stage.perform(.sign(.owner(.automation(body))), card: nil)
    case .talk(let thread, let bot, let words):
      stage.surface = nil
      stage.wish = Wish(bot: bot, thread: thread, words: words)
      stage.talk = thread
    case nil: break
    }
  }

  private func ask(_ idea: ReadyAutomation, _ act: String) async -> ReadyDone? {
    guard let place else { return nil }
    let blanks = self[idea]
    var body: JSONObject = [
      "bot": .string(place.bot), "space": .string(place.space), "act": .string(act),
      "at": .string(blanks.at(idea.when.kind)),
    ]
    if idea.when.kind == .week { body["day"] = .integer(Int64(blanks.day)) }
    let about = self.about(of: idea)
    if !about.isEmpty { body["about"] = .string(about) }
    guard let answer = await now(idea, "POST /automations/ready/\(idea.id)", body) else {
      return nil
    }
    do {
      return try JSONDecoder().decode(ReadyDone.self, from: JSONEncoder().encode(answer))
    } catch {
      refused[idea.id] = Words.problem(error)
      return nil
    }
  }

  private func now(_ idea: ReadyAutomation, _ route: String, _ body: JSONObject) async -> JSONValue?
  {
    guard !isBusy else { return nil }
    isBusy = true
    defer { isBusy = false }
    refused[idea.id] = nil
    do {
      return try await stage.host.now(Mutation(kind: .other, route: route, body: body))
    } catch is CancellationError { return nil } catch {
      refused[idea.id] = IdeaWords.problem(error)
      return nil
    }
  }
}
