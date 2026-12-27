import Foundation
import Testing
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// Work that is ready to be switched on: pick one, fill two blanks, try it, on (L19a).
@MainActor @Suite struct IdeasTests {
  private func opened() async throws -> (
    demo: Demo, workspace: Workspace, stage: Stage, model: IdeasModel
  ) {
    let (demo, workspace) = try await open(.talks)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = IdeasModel(bot: nil, stage: stage)
    await model.load()
    return (demo, workspace, stage, model)
  }

  private func at(_ hour: Int, _ minute: Int) throws -> Date {
    try #require(Calendar.current.date(bySettingHour: hour, minute: minute, second: 0, of: .now))
  }

  @Test func theListIsTheOneOfTheMac() async throws {
    let (demo, _, _, model) = try await opened()
    #expect(model.isLoaded && model.problem == nil)
    #expect(model.ideas == Samples.ideas.ready)
    let morning = try #require(model.idea("morning-brief"))
    let week = try #require(model.idea("week-ahead"))
    #expect(IdeaWords.line(morning) == "On, every weekday at 07:30")
    #expect(IdeaWords.line(week) == week.line)
    #expect(IdeaWords.on(morning) != IdeaWords.on(week))
    #expect(await demo.daemon.ideas?.asked.isEmpty == true)
  }

  /// A kind of blank that this app does not know would be one that nobody can fill.
  @Test func whatThisAppCannotAskIsLeftOut() async throws {
    let host = HarnessHost()
    var odd = Samples.ideas
    odd.ready[0].when.kind = .unknown("moon")
    odd.ready[1].about?.kind = .unknown("song")
    host.answers["/automations/ready?bot=poppy"] = try JSONEncoder().encode(odd)
    let stage = Stage(host: host, catalog: Catalog(registrations))
    let model = IdeasModel(bot: "poppy", stage: stage)
    await model.load()
    #expect(model.ideas.map(\.id) == ["birthday", "disk-full"])
  }

  @Test func withoutTheMacItSaysSo() async {
    let stage = Stage(host: HarnessHost(), catalog: Catalog(registrations))
    let model = IdeasModel(bot: nil, stage: stage)
    await model.load()
    #expect(!model.isLoaded && model.problem != nil)
    #expect(stage.problem == nil)
  }

  @Test func theBlanksGoAsTheMacReadsThem() async throws {
    let (demo, _, _, model) = try await opened()
    let week = try #require(model.idea("week-ahead"))
    #expect(model[week].at(.week) == "17:00")
    model[week].date = try at(8, 5)
    model[week].day = 1
    model[week].about = "  the house "
    #expect(await model.tryOut(week))
    let disk = try #require(model.idea("disk-full"))
    model[disk].choice = "50"
    #expect(await !model.tryOut(disk))
    let birthday = try #require(model.idea("birthday"))
    #expect(!model.isFilled(birthday), "nobody was named")
    model[birthday].date = try #require(
      Calendar(identifier: .gregorian).date(from: DateComponents(year: 1990, month: 3, day: 7)))
    model[birthday].about = "my sister"
    #expect(model.isFilled(birthday))
    #expect(await !model.switchOn(birthday))
    let asked = try #require(await demo.daemon.ideas?.asked)
    #expect(asked.map(\.at) == ["08:05", "50", "1990-03-07"])
    #expect(asked.map(\.day) == [1, nil, nil])
    #expect(asked.map(\.about) == ["the house", nil, "my sister"])
    #expect(asked.map(\.act) == [.try, .try, .on])
    #expect(asked.allSatisfy { $0.bot == "poppy" && $0.space == "personal" })
  }

  /// What a bot has to think about is asked for by the owner alone: the words wait in the field of a new talk.
  @Test func aTryOfABotIsSentByTheOwner() async throws {
    let (demo, workspace, stage, model) = try await opened()
    let before = await demo.daemon.threads.count
    let sent = await demo.daemon.messages.count
    let week = try #require(model.idea("week-ahead"))
    #expect(await model.tryOut(week))
    #expect(stage.wish == nil, "the sheet is still open")
    await model.goOn()
    let wish = try #require(stage.wish)
    #expect(wish.bot == "poppy" && wish.words.hasPrefix("Do this once now"))
    let threads = await demo.daemon.threads
    #expect(threads.count == before + 1)
    let made = try #require(threads.first { $0.id == stage.talk })
    #expect(wish.thread == made.id)
    #expect(made.space == "personal")

    // The talk opens before the roster has its bot. Only the face changes when it catches up.
    let roster = RosterModel(workspace: workspace)
    let first = roster.face(of: made.id)
    #expect(stage.pendingWish(for: made.id, bot: first.slug) == nil)
    #expect(stage.pendingWish(for: made.id, bot: "atlas") == nil)
    #expect(stage.pendingWish(for: "another-talk", bot: made.bot) == nil)
    #expect(stage.wish == wish)
    let ready = try #require(stage.pendingWish(for: made.id, bot: made.bot))
    let talk = ThreadModel(made.id, workspace: workspace)
    talk.take(ready)
    #expect(talk.composer.text == wish.words)
    #expect(await demo.daemon.messages.count == sent)
  }

  @Test func aTryOfCodeIsShownAtOnceAndForgottenWithTheNextBlank() async throws {
    let (_, _, stage, model) = try await opened()
    let disk = try #require(model.idea("disk-full"))
    #expect(await !model.tryOut(disk))
    #expect(model.said["disk-full"]?.contains("The disk gets full") == true)
    model[disk].choice = "50"
    #expect(model.said["disk-full"] == nil)
    await model.goOn()
    #expect(stage.signing == nil && stage.talk == nil)
  }

  @Test func whatCodeDoesIsOnAtOnceAndOffAgain() async throws {
    let (_, _, stage, model) = try await opened()
    #expect(await !model.switchOn(try #require(model.idea("disk-full"))))
    let on = try #require(model.idea("disk-full"))
    #expect(on.on != nil && model.said["disk-full"] != nil)
    #expect(stage.signing == nil)
    await model.turnOff(on)
    #expect(model.idea("disk-full")?.on == nil)
    #expect(model.said["disk-full"] == nil && model.refused["disk-full"] == nil)
  }

  /// The sheet shows all that it does, and signs the number of exactly this version.
  @Test func whatNeedsAModelIsReadAndSigned() async throws {
    let (_, workspace, stage, model) = try await opened()
    #expect(await model.switchOn(try #require(model.idea("week-ahead"))))
    #expect(model.idea("week-ahead")?.on == nil)
    await model.goOn()
    let signing = SigningModel(try #require(stage.signing), workspace: workspace) {}
    await signing.load()
    guard case .owner(let body, _, let words, _) = signing.content else {
      Issue.record("there is nothing to sign")
      return
    }
    #expect(OwnerWords.automations(body).map(\.slug) == ["week-ahead"])
    #expect(words.contains("Runs: every Sunday at 17:00"))
    signing.end(of: signing.reading, isVisible: true)
    await signing.sign()
    #expect(signing.isDone && signing.problem == nil)
    await model.load()
    #expect(model.idea("week-ahead")?.on != nil)

    // The same number once more: it waits no longer.
    let old = SigningModel(try #require(stage.signing), workspace: workspace) {}
    await old.load()
    guard case .refused = old.content else {
      Issue.record("it can be signed twice")
      return
    }
  }

  @Test func noSignatureWhenTheDetailsCannotBeRead() async throws {
    let (demo, workspace, stage, model) = try await opened()
    #expect(await model.switchOn(try #require(model.idea("week-ahead"))))
    await model.goOn()
    await demo.daemon.turn { $0.ideas = nil }
    let signing = SigningModel(try #require(stage.signing), workspace: workspace) {}
    await signing.load()
    signing.end(of: signing.reading, isVisible: true)
    #expect(!signing.canSign)
    guard case .refused = signing.content else {
      Issue.record("The sheet must explain why it cannot be signed.")
      return
    }
  }

  @Test func whyItWasRefusedIsSaidWhereItCanBeMendedAndInPlainWords() {
    func said(_ code: ErrorCode, _ field: String? = nil) -> String {
      IdeaWords.problem(
        DaemonError.refused(
          ErrorBody(
            code: code, message: "", retryable: false,
            details: field.map { ["field": .string($0)] })))
    }
    let all = [
      said(.invalidArgument, "at"), said(.invalidArgument, "about"), said(.conflict),
      said(.notFound),
    ]
    #expect(Set(all).count == all.count)
    let shown =
      all + [
        IdeaWords.title, IdeaWords.card, IdeaWords.card("Poppy"), IdeaWords.tryIt, IdeaWords.off,
      ]
    for words in shown {
      let ours = /\b(automations?|runs?|triggers?|cron|models?|versions?)\b/.ignoresCase()
      #expect(words.firstMatch(of: ours) == nil, "“\(words)” has a word of ours")
    }
    #expect(IdeaWords.day(0, in: Calendar(identifier: .gregorian)) != IdeaWords.day(6))
  }
}
