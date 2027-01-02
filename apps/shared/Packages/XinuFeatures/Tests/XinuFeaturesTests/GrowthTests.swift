import Foundation
import Testing
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

/// What the page about updates says of the bots, and what the owner does there, on a daemon that is played.
@MainActor @Suite struct GrowthTests {
  nonisolated private static let offers = ["prp_a", "prp_b"].map {
    ProposalRecord(
      id: $0, kind: .soul, target: "bots/travel", diff: "@@ -1 +1 @@\n-Mine \($0)\n+New \($0)",
      origin: .system, source: .object([:]), tainted: false, state: .open, createdAt: 1)
  }

  nonisolated private static func got(
    _ bot: Slug, _ version: String, at: Millis = 1, _ state: UpdateOfBot.State = .given,
    commit: String? = "c1", offers: [String] = []
  ) -> UpdateOfBot {
    UpdateOfBot(
      bot: bot, name: bot.capitalized, version: version, state: state, at: at, commit: commit,
      offers: offers)
  }

  private func page() async throws -> (
    daemon: FakeDaemon, workspace: Workspace, stage: Stage, model: UpdateModel
  ) {
    let (demo, workspace) = try await open(.empty)
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    return (demo.daemon, workspace, stage, UpdateModel(stage: stage))
  }

  // MARK: What each bot got

  @Test func eachBotHasItsNewestAndWhatStillAsks() {
    var status = UpdateStatus(current: UpdateCurrent(version: "1.2.0", commit: ""), ways: .ready)
    status.bots = [
      Self.got("travel", "1.0.0", at: 1, offers: ["prp_a"]), Self.got("travel", "1.1.0", at: 2),
      Self.got("travel", "1.2.0", at: 3), Self.got("mara", "1.2.0", at: 3, .takenBack),
      Self.got("post", "1.2.0", at: 3, .skipped, commit: nil),
      // Nothing was written and nothing waits any more, so there is nothing to tell.
      Self.got("coach", "1.2.0", at: 3, commit: nil),
    ]
    let bots = GrowthWords.bots(status)
    #expect(Set(bots.map(\.id)) == ["travel.1.2.0", "mara.1.2.0", "post.1.2.0", "travel.1.0.0"])
    let of = { (id: String) in bots.first { $0.id == id } }
    #expect(of("travel.1.2.0")?.undo == "1.2.0" && of("travel.1.2.0")?.offers == [])
    #expect(of("travel.1.0.0")?.offers == ["prp_a"])
    #expect(of("travel.1.0.0")?.text.contains("yours stay until you say otherwise") == true)
    #expect(of("mara.1.2.0")?.undo == nil && of("mara.1.2.0")?.text.contains("took back") == true)
    #expect(of("post.1.2.0")?.text.contains("works as before") == true)
    #expect(of("post.1.2.0")?.undo == nil)
    #expect(GrowthWords.bots(nil).isEmpty)
  }

  @Test func whatABotGotIsTakenBackByOneTap() async throws {
    let (daemon, _, stage, model) = try await page()
    await daemon.turn { $0.update.bots = [Self.got("travel", "1.1.0")] }
    await model.read()
    let version = try #require(model.bots.first?.undo)
    await model.undo(version, of: "travel")
    #expect(model.problem == nil && stage.signing == nil)
    #expect(await daemon.update.bots?.first?.state == .takenBack)
    #expect(model.bots.first?.undo == nil)
    // It was taken back already: the page says that this did nothing.
    await model.undo(version, of: "travel")
    #expect(model.problem != nil)
  }

  // MARK: Where both changed the same

  @Test func theOwnersWordsStayUntilTheyTakeTheNewOnes() async throws {
    let (daemon, _, stage, model) = try await page()
    await daemon.turn {
      $0.update.bots = [Self.got("travel", "1.1.0", offers: ["prp_a", "prp_b"])]
      $0.shippedOffers = Self.offers
    }
    await model.read()
    await model.compare(try #require(model.bots.first))
    let route = try #require(stage.surface)
    #expect(route.surface == OfferSurface.id && stage.catalog.hasSurface(OfferSurface.id))
    #expect(route.parameters["offers"] == "prp_a,prp_b")

    // One after the other, and the last closes it.
    let offer = OfferModel(offers: ["prp_a", "prp_b"], stage: stage)
    await offer.read()
    #expect(offer.offer?.id == "prp_a" && !offer.isOver)
    await offer.keepMine()
    #expect(offer.offer?.id == "prp_b" && !offer.isOver)
    await offer.take()
    #expect(offer.offer == nil && offer.isOver && offer.problem == nil && stage.problem == nil)
    #expect(await daemon.shippedOffers.isEmpty)
    await model.read()
    #expect(model.bots.first?.offers == [])
  }

  @Test func whatWasAnsweredElsewhereIsLeftOut() async throws {
    let (daemon, _, stage, _) = try await page()
    await daemon.turn { $0.shippedOffers = [Self.offers[1]] }
    let offer = OfferModel(offers: ["prp_a", "prp_b"], stage: stage)
    await offer.read()
    #expect(offer.offer?.id == "prp_b")
    let over = OfferModel(offers: ["prp_a"], stage: stage)
    await over.read()
    #expect(over.isOver && over.offer == nil)
  }

  /// What a bot does by itself is taken only with the owner's signature, for the very text that is shown.
  @Test func anAutomationNeedsTheSignature() async throws {
    let (daemon, workspace, stage, _) = try await page()
    await daemon.turn {
      $0.shippedOffers = [Self.offers[0]]
      $0.signedProposals = ["prp_a"]
    }
    let offer = OfferModel(offers: ["prp_a"], stage: stage)
    await offer.read()
    await offer.take()
    #expect(offer.isSigning && !offer.isOver)
    #expect(await daemon.shippedOffers.count == 1)
    let sheet = SigningModel(
      try #require(stage.signing), workspace: workspace, close: stage.endSigning)
    await sheet.load()
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.problem == nil && !offer.isSigning)
    await offer.read()
    #expect(offer.isOver)
    #expect(await daemon.shippedOffers.isEmpty)
  }

  // MARK: What runs out

  @Test func whatRunsOutHasItsDayAndWhatToDo() async throws {
    let (daemon, _, _, model) = try await page()
    let (day, now) = (TimeInterval(24 * 60 * 60), Date())
    #expect(model.endings.isEmpty)
    await daemon.turn {
      $0.update.upkeep = [
        DateRow(
          kind: "model_end", name: "A model", at: (now + 20 * day).millis, action: "Choose one."),
        DateRow(kind: "price_list", name: "The prices", at: (now - day).millis, action: "Install."),
        DateRow(kind: "care", name: "Nobody came", at: (now - 9 * day).millis, action: "Ask."),
      ]
    }
    await model.read()
    let endings = model.endings
    #expect(endings.map(\.name) == ["Nobody came", "The prices", "A model"])
    #expect(endings.map(\.action) == ["Ask.", "Install.", "Choose one."])
    // The first one is a whole sentence with its own month in it.
    #expect(endings.first?.day == nil)
    #expect(endings.dropFirst().first?.day?.hasPrefix("Over since ") == true)
    #expect(endings.last?.day?.hasPrefix("Until ") == true)
  }

  // MARK: What is on trial

  @Test func aPartOnTrialIsSwitchedForAllOrForOne() async throws {
    let (daemon, _, _, model) = try await page()
    let bots = [("travel", "Travel"), ("mara", "Mara"), ("post", "Post")].map {
      FeatureOfBot(bot: $0.0, name: $0.1, on: true)
    }
    await daemon.turn {
      $0.features = [
        FeatureState(
          id: "trackers", name: "Lists", line: "A bot keeps a list.", until: "2027-06-01", on: true,
          bots: bots)
      ]
    }
    await model.read()
    let stands = { model.trials.first?.stands }
    #expect(stands() == "On for all your bots.")
    await model.turn("trackers", on: false, for: "travel")
    #expect(stands() == "On for all your bots but Travel.")
    await model.turn("trackers", on: false, for: "mara")
    #expect(stands() == "On for all your bots but Travel and Mara.")
    await model.turn("trackers", on: false, for: nil)
    #expect(stands() == "Off. What it kept is still there." && model.trials.first?.isOn == false)
    await model.turn("trackers", on: true, for: "post")
    #expect(stands() == "On for Post, and off for all others.")
    #expect(model.problem == nil)
    await model.turn("nothing", on: true, for: nil)
    #expect(model.problem != nil)
  }

  // MARK: The page

  @Test func whatIsNewIsToldByVersionAndByName() async throws {
    let (daemon, _, _, model) = try await page()
    let news = [
      UpdateNews(
        version: "1.1.0",
        notes: [UpdateNote(text: "Faster."), UpdateNote(name: "Travel", text: "Finds trains.")]),
      UpdateNews(version: "1.0.1", notes: []),
      UpdateNews(version: "1.0.0", notes: [UpdateNote(text: "First.")]),
    ]
    await daemon.turn { $0.update.news = news }
    await model.read()
    #expect(model.news.map(\.version) == ["1.1.0", "1.0.0"])
    #expect(GrowthWords.lines(news[0]) == "- Faster.\n- Travel: Finds trains.")
    // The notes of the one that waits hold the news.
    await daemon.turn {
      $0.update.available = UpdateOffer(version: "1.2.0", commit: "", digest: "", notes: "More")
    }
    await model.read()
    #expect(model.news.isEmpty)
  }

  /// A Mac that puts a version in place, or waits for the owner's word, has nothing of this to switch.
  @Test func nothingOfItShowsWhileTheMacIsBusy() async throws {
    let (daemon, _, _, model) = try await page()
    await daemon.turn {
      $0.update.bots = [Self.got("travel", "1.1.0")]
      $0.update.news = [UpdateNews(version: "1.1.0", notes: [UpdateNote(text: "Faster.")])]
      $0.features = [
        FeatureState(id: "trackers", name: "Lists", line: "", until: "", on: true, bots: [])
      ]
    }
    await model.read()
    #expect(!model.bots.isEmpty && !model.news.isEmpty && !model.trials.isEmpty)
    await daemon.turn {
      $0.update.state = UpdateState(state: .installing, at: 1, version: "1.2.0")
    }
    await model.read()
    #expect(model.bots.isEmpty && model.news.isEmpty && model.trials.isEmpty)
  }
}
