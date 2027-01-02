#if DEBUG
  import Foundation
  import XinuProtocol
  import XinuSigning

  /// Work that is ready to be switched on, as the daemon offers it. What a bot has to think about waits for a signature.
  public struct FakeIdeas: Sendable {
    public private(set) var answer: ReadyAnswer
    /// Those that need a model, with the words that stand on their sheet.
    private let texts: [Slug: String]
    /// What waits for a signature, by its short name.
    private var waiting: [Slug: AutomationSheet] = [:]
    public private(set) var asked: [ReadyRequest] = []

    public init(_ answer: ReadyAnswer, signed texts: [Slug: String]) {
      self.answer = answer
      self.texts = texts
    }

    func sheets() -> AutomationsAnswer {
      AutomationsAnswer(automations: [], resting: Array(waiting.values))
    }

    mutating func act(_ id: Slug, _ request: ReadyRequest) -> ReadyDone? {
      guard request.bot == answer.bot, request.space == answer.space else { return nil }
      guard let place = answer.ready.firstIndex(where: { $0.id == id }) else { return nil }
      asked.append(request)
      let idea = answer.ready[place]
      let when = "every day at \(request.at)"
      switch (request.act, texts[id]) {
      case (.on, let text?):
        let version = asked.count
        let sheet = AutomationSheet(
          ref: AutomationRef(
            bot: request.bot, slug: id, version: version,
            digest: sha256Hex("\(id) \(version) \(request.at)")),
          automation: [:],
          cost: CostLine(
            form: .model, runsPerMonth: 31, modelRunsPerMonthMax: 31, monthMicroMax: 3_100_000,
            words: idea.cost),
          when: when, next: [], addresses: [], text: text)
        waiting[id] = sheet
        return ReadyDone(sheet: sheet)
      case (.on, nil):
        answer.ready[place].on = ReadyOn(slug: id, when: when)
        return ReadyDone(line: "“\(idea.title)” is on.")
      case (_, _?): return ReadyDone(message: "Do this once now: \(idea.title).")
      case (_, nil): return ReadyDone(shown: "“\(idea.title)” comes \(when).")
      }
    }

    /// False: nothing with this number waits.
    mutating func sign(_ refs: [AutomationRef]) -> Bool {
      guard refs.allSatisfy({ waiting[$0.slug]?.ref == $0 }) else { return false }
      for ref in refs {
        guard let sheet = waiting.removeValue(forKey: ref.slug),
          let place = answer.ready.firstIndex(where: { $0.id == ref.slug })
        else { continue }
        answer.ready[place].on = ReadyOn(slug: ref.slug, when: sheet.when)
      }
      return true
    }

    mutating func turnOff(_ slug: Slug) {
      guard let place = answer.ready.firstIndex(where: { $0.on?.slug == slug }) else { return }
      answer.ready[place].on = nil
    }
  }
#endif
