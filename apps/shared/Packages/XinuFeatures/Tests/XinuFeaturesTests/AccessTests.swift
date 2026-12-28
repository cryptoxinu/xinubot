import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSigning
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

@MainActor @Suite("access.app") struct AccessTests {
  private func sheet(_ body: OwnerBody, _ workspace: Workspace) async -> SigningModel {
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) {}
    await model.load()
    return model
  }

  private func faces(_ demo: Demo) -> [String] { demo.vault.state.withLock { $0.prompts } }

  @Test func oneSignatureTurnsItOnAndOneTapTakesItBack() async throws {
    let (demo, workspace) = try await open(.empty)
    let access = AccessModel(workspace: workspace)
    await access.load()
    #expect(!access.isFull(nil) && access.manifest != nil)

    let body = try #require(try await access.turnOn(nil))
    #expect(!access.isFull(nil), "asked for is not signed")
    let model = SigningModel(
      SigningItem(request: .owner(body), card: nil), workspace: workspace
    ) {}
    model.end(of: model.reading, isVisible: true)
    await model.load()
    guard case .owner(_, let text?, let words, _) = model.content else {
      Issue.record("no text")
      return
    }
    #expect(ChangeWords.isFullAccess(text) && words.isEmpty, "the whole text is shown")
    #expect(OwnerWords.act(body, text) == "Turn on")
    #expect(model.change != nil && model.leave == "Not now", "Decline and Not now are separate")
    #expect(!model.canSign, "it has not been read")
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(faces(demo) == ["Turn on full access"])
    await access.load()
    #expect(access.isFull(nil) && access.isFull("poppy") && !access.hasNews(nil))
    #expect(access.sends(to: .known), "the same signature covers mail to people the owner knows")
    #expect(PeopleKind.shown.filter { access.sends(to: $0) } == [.known])

    #expect(try await access.askFirst(nil) == nil, "nothing to sign")
    #expect(!access.isFull(nil) && !access.isFull("poppy"))
    #expect(faces(demo).count == 1)
  }

  /// The daemon says what holds. The page makes nothing of its own out of what was signed.
  @Test func whatHoldsIsWhatTheDaemonSays() async throws {
    let (_, workspace) = try await open(.empty)
    typealias Full = Rules.FullAccess
    let signed = JSONValue.object(["choice": .string("on"), "manifest": .string("old")])
    let access = AccessModel(
      workspace: workspace,
      rules: Rules(
        items: [
          Rules.Item(kind: "thing_setting", key: "full_access", value: signed),
          Rules.Item(kind: "thing_setting", key: "send.new", value: .string("send"), counts: false),
        ],
        fullAccess: Full(
          manifest: "new", every: .init(.full, news: true),
          bots: [
            .init("poppy", own: false, .init(.full, news: true)),
            .init("ledger", own: true, .init(.askFirst)),
            .init("scout", own: true, .init(.otherVersion)),
          ])))
    #expect(access.isFull(nil) && access.isFull("poppy") && access.hasNews("poppy"))
    #expect(!access.isFull("ledger") && !access.hasNews("ledger"))
    #expect(!access.isFull("scout") && !access.hasNews("scout"))
    #expect(access.isOfOtherVersion("scout") && !access.isOfOtherVersion("ledger"))
    #expect(!access.sends(to: .new) && !access.reaches)
    #expect(access.own == ["ledger", "scout"])
  }

  /// Whoever wants to be asked says so at once, and signs nothing for it.
  @Test func askFirstCanBeTheFirstChoice() async throws {
    let (demo, workspace) = try await open(.empty)
    let access = AccessModel(workspace: workspace)
    await access.load()
    #expect(!access.hasChosen && access.canAskFirst)
    #expect(try await access.askFirst(nil) == nil, "nothing to sign")
    #expect(access.hasChosen && !access.canAskFirst && !access.isFull(nil))
    #expect(await demo.daemon.settings.choices["full_access"] == .string("ask_first"))
    #expect(faces(demo).isEmpty)

    // One bot has full access of its own, which the same tap takes back.
    let mixed = Rules.FullAccess(
      manifest: "new", every: .init(.askFirst), bots: [.init("poppy", own: true, .init(.full))])
    #expect(
      AccessModel(workspace: workspace, rules: Rules(items: [], fullAccess: mixed)).canAskFirst)
  }

  /// A word that this app does not know is no yes.
  @Test func anUnknownWordIsNotTakenForFullAccess() throws {
    let text = #"{"manifest":"a","reaches":false,"every":{"holds":"half","news":false},"bots":[]}"#
    let said = try JSONDecoder().decode(Rules.FullAccess.self, from: Data(text.utf8))
    #expect(said.every.holds == .otherVersion)
  }

  /// "Ask first" that the Mac did not get is said to be still to do, and is not kept as if it held.
  @Test func withoutALinkFullAccessIsSaidToBeStillOn() async throws {
    let (demo, workspace) = try await open(.empty)
    let access = AccessModel(workspace: workspace)
    try await turnedOn(access, workspace)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    await #expect(throws: StillOn.self) { try await access.askFirst(nil) }
    #expect(access.isFull(nil))
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { workspace.link.isLive }
    #expect(try await access.askFirst(nil) == nil)
    #expect(!access.isFull(nil))
  }
  /// While Xinu Bot does not come up at the Mac, it answers only what an update needs. Nothing is said to be off or missing
  /// then: what was known stays, and what is not known is not made up.
  @Test func aMacThatDoesNotComeUpHasNoAccessTurnedOff() async throws {
    let (demo, workspace) = try await open(.empty)
    let known = AccessModel(workspace: workspace)
    try await turnedOn(known, workspace)
    #expect(!known.isOutOfReach)
    await demo.daemon.turn {
      $0.waitsForUpdate = true
      $0.cut()
    }
    try await eventually("it waits") { workspace.link == .updateWaits }
    await known.load()
    #expect(known.isFull(nil) && known.manifest != nil && !known.isOutOfReach)
    await #expect(throws: StillOn.self) { try await known.askFirst(nil) }

    let fresh = AccessModel(workspace: workspace)
    await fresh.load()
    #expect(fresh.rules == nil && fresh.isOutOfReach)
    await demo.daemon.turn { $0.waitsForUpdate = false }
    try await eventually("live again") { workspace.link.isLive }
    await fresh.load()
    #expect(fresh.isFull(nil) && !fresh.isOutOfReach)
  }
  private func turnedOn(_ access: AccessModel, _ workspace: Workspace) async throws {
    await access.load()
    let model = await sheet(try #require(try await access.turnOn(nil)), workspace)
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    await access.load()
    #expect(access.isFull(nil))
  }

  /// The sheet says "Turn on full access" only of a change that does that and nothing else.
  @Test func aMixedChangeHasNoTitleOfFullAccess() {
    let on = #"thing_setting full_access: not set -> {"choice":"on","manifest":"a"} (loosens)"#
    let known = #"thing_setting send.known: not set -> "send" (loosens)"#
    #expect(ChangeWords.isFullAccess("\(on)\nFull access for every bot."))
    #expect(ChangeWords.isFullAccess("\(on)\nA\n\(known)\nB"))
    for text in [Samples.access, Samples.newAccess] { #expect(ChangeWords.isFullAccess(text)) }
    let others = [
      #"thing_setting */*/shell.run: not set -> "allow" (loosens)"#,
      #"thing_setting mac_approval_on_host: not set -> "allow" (loosens)"#,
      #"bot_permission poppy.mode: not set -> "run_everything" (loosens)"#,
    ]
    for other in others {
      #expect(!ChangeWords.isFullAccess("\(on)\nFull access for every bot.\n\(other)\nMore"))
      #expect(!ChangeWords.isFullAccess("\(other)\nMore\n\(on)\nFull access for every bot."))
    }
    #expect(!ChangeWords.isFullAccess("Changed in the file rules/things.yaml\n\(on)"))
    #expect(
      !ChangeWords.isFullAccess("Full access for every bot."), "a sentence alone says nothing")
    #expect(!ChangeWords.isFullAccess("\(known)\nPeople you have written to: send"))
    #expect(
      !ChangeWords.isFullAccess(#"thing_setting full_access: {"choice":"on"} -> "ask_first""#))
  }

  /// The sheet of a version whose list reaches other people, and that of a daemon that does not say whether it does.
  private var sending: String {
    Samples.access.split(separator: "\n").filter { !$0.hasPrefix("In this version") }
      .joined(separator: "\n")
  }

  @Test func fullAccessLeadsWithWhatCanHappenBeforeYouSeeIt() throws {
    let page = try #require(FullAccessWords(sending))
    let lead = page.consequences.joined(separator: " ")
    #expect(lead.contains("people you’ve written to"))
    #expect(lead.contains("without your review"))
    #expect(lead.contains("can’t recall"))
    #expect(lead.contains("while you’re away"))
    #expect(lead.contains("change files"))
    #expect(lead.contains("run programs"))
    #expect(page.risks.count == 3)
    #expect(page.risks.contains { $0.contains("Outside text") })
    #expect(page.risks.contains { $0.contains("all your permissions") })
    #expect(page.risks.contains { $0.contains("promises") })
    #expect(!page.risks.contains { $0.contains("Accepted risk") })
    #expect(page.turnOff.contains("What bots may do") && page.turnOff.contains("Ask first again"))

    // BR8-17: all three warnings, both lists and the exact settings still stand on the open sheet.
    let signed = AddedHyphens.look(at: WholeChange(text: Samples.access), size: .large)
    let shown = AddedHyphens.look(
      at: WholeChange(text: Samples.access, fullAccess: true), size: .large)
    #expect(signed.texts > Samples.access.split(separator: "\n").count)
    // A line on what the owner's own choices keep off, then a heading for the signed risks.
    #expect(shown.texts == signed.texts + 2 && shown.cut == 0)
  }

  /// An older daemon has one list for what asks and what is off, so the sheet says above it which is which.
  @Test func theOneListOfAnOlderDaemonStillSaysWhatIsOff() {
    let old = Samples.access.replacing("What still asks you first:", with: ChangeWords.offOrAsks)
      .replacing("What stays off:\n", with: "")
    let signed = AddedHyphens.look(at: WholeChange(text: old), size: .large)
    let shown = AddedHyphens.look(at: WholeChange(text: old, fullAccess: true), size: .large)
    #expect(shown.texts == signed.texts + 6 && shown.cut == 0)
  }

  /// The list of this version has nothing on it that reaches other people.
  @Test func aChoiceToSendPromisesNoMessageThatCannotGoOut() throws {
    let lead = try #require(FullAccessWords(Samples.access)).consequences.joined(separator: " ")
    #expect(lead.contains("Messages to people you’ve written to are set to “send”"))
    #expect(lead.contains("once you sign for a version that can send"))
    #expect(!lead.contains("without your review") && !lead.contains("can’t recall"))
  }

  /// What the daemon says of messages and of the mode of a bot, as both sides read it from one file
  /// (`daemon/test/policy/access.test.ts`).
  private func shared() throws -> (noneSends: String, onlyReads: String, grantSends: String) {
    struct Said: Decodable {
      let noneSends: String
      let onlyReads: String
      let grantSends: String
    }
    var root = URL(filePath: #filePath)
    for _ in 0..<7 { root.deleteLastPathComponent() }
    let file = root.appending(path: "proto/fixtures/access-words.json")
    let said = try JSONDecoder().decode(Said.self, from: Data(contentsOf: file))
    return (said.noneSends, said.onlyReads, said.grantSends)
  }

  @Test func whatElseLetsABotReachOthersIsSaidFirstAndInTheWordsOfTheDaemon() throws {
    let said = try shared().noneSends
    let page = try #require(FullAccessWords(Samples.access))
    #expect(page.consequences.first == said)
    #expect(try #require(FullAccessWords(Samples.newAccess)).consequences.first == said)
    #expect(RuleWords.noneSends == said, "the page of full access says the same")
    #expect(GrantWords.sends == (try shared().grantSends), "and so does the sheet of a permission")
    for part in [
      "A permission that you signed", "waits for your Send", "own mode is to work without asking",
      "while you are there",
    ] {
      #expect(said.contains(part), "\(part)")
    }
  }

  /// The daemon may say more after the beginning that both sides keep, and that is what the owner reads.
  @Test func theLineOfTheDaemonIsShownAsItIs() throws {
    let start = "In this version full access lets no bot send by itself"
    let other = "\(start). A permission or the mode of the bot can."
    let text = Samples.access.split(separator: "\n").map {
      $0.hasPrefix(start) ? other : String($0)
    }
    .joined(separator: "\n")
    let page = try #require(FullAccessWords(text))
    let before = try #require(FullAccessWords(Samples.access))
    #expect(page.consequences.first == other)
    #expect(page.consequences.dropFirst() == before.consequences.dropFirst())
    #expect(page.risks == before.risks)
  }

  /// "Show me first" is a choice for full access too, and promises no review of what something else lets go.
  @Test func noChoiceOfThisVersionPromisesAReview() throws {
    let change = """
      thing_setting full_access: not set -> {"choice":"on","manifest":"a"} (loosens)
      thing_setting send.known: "send" -> "show"
      People you have written to: show me first.
      thing_setting send.public: not set -> "send" (loosens)
      Anything public: send without showing you first.
      In this version full access lets no bot send by itself.
      """
    let lead = try #require(FullAccessWords(change)).consequences
    #expect(lead.first == "In this version full access lets no bot send by itself.")
    #expect(lead.contains("Messages to people you’ve written to are set to “show me first”."))
    #expect(lead.contains("Public posts are set to “send”."))
    #expect(!lead.contains { $0.contains("You review") || $0.contains("without your review") })
  }

  @Test func theRiskOfOutsideTextSaysWhatItCanDoInThisVersion() throws {
    for (text, reach) in [
      (Samples.access, "Once you sign for a version that can send, it could also trick a bot"),
      (sending, "If that check misses something, a message could still reach people you set to"),
    ] {
      let risks = try #require(FullAccessWords(text)).risks
      let outside = try #require(risks.first { $0.contains("Outside text") })
      #expect(outside.contains("changing files"))
      #expect(outside.contains("asks before it sends") == (text == sending))
      #expect(outside.contains(reach) && outside.contains("people you set to “send”"))
    }
    let now = try #require(FullAccessWords(Samples.access)).risks.joined(separator: " ")
    #expect(!now.contains("could still reach"), "full access has no such way yet")
  }

  /// A daemon that does not say that nothing is sent keeps the wider warning.
  @Test func anOlderDaemonKeepsTheWiderWarning() throws {
    let lead = try #require(FullAccessWords(sending)).consequences
    #expect(
      Array(lead.prefix(2)) == [
        "Messages to people you’ve written to can go out without your review.",
        "You can’t recall a sent message.",
      ])
    #expect(!lead.contains { $0.contains("lets no bot send") })
  }

  @Test func theLeadFollowsTheNewChoiceForEachRecipient() throws {
    let change = """
      thing_setting poppy.full_access: not set -> {"choice":"on","manifest":"a"} (loosens)
      thing_setting send.known: "send" -> "show"
      thing_setting send.group: "show" -> "send" (loosens)
      """
    let page = try #require(FullAccessWords(change))
    let lead = page.consequences.joined(separator: " ")
    #expect(lead.contains("You review messages to people you’ve written to"))
    #expect(lead.contains("Messages to groups and lists can go out without your review"))
    #expect(lead.contains("all bots with full access"))
    #expect(page.turnOff.contains("May do") && page.turnOff.contains("Ask first again"))
    #expect(!lead.contains("change files") && !lead.contains("run programs"))
    #expect(FullAccessWords(change + "\nthing_setting other: not set -> \"on\"") == nil)
  }

  @Test func fullAccessDoesNotAssumeWhoCanReceiveMessages() throws {
    let choice = try #require(sending.components(separatedBy: "thing_setting send.").first)
    let lead = try #require(FullAccessWords(choice)).consequences.joined(separator: " ")
    #expect(lead.contains("existing message choices"))
    #expect(!lead.contains("without your review"))
    let show = choice + #"thing_setting send.known: "send" -> "show""#
    let review = try #require(FullAccessWords(show)).consequences.joined(separator: " ")
    #expect(review.contains("You review messages"))
    #expect(!review.contains("without your review") && !review.contains("can’t recall"))
  }

  /// What was chosen for messages before is no part of the change. The sheet still says that nothing goes out by itself.
  @Test func theSheetSaysWhereNoMessageGoesWithoutAChoiceForMessages() throws {
    let alone = try #require(
      Samples.access.components(separatedBy: "thing_setting send.").first)
    for text in [Samples.access, alone] {
      let first = try #require(FullAccessWords(text)?.consequences.first)
      #expect(first == RuleWords.noneSends)
    }
  }

  @Test func aNewWebPermissionDoesNotAnnounceFilesProgramsOrSending() throws {
    let page = try #require(FullAccessWords(Samples.newAccess))
    #expect(page.consequences.count == 1 && page.risks.isEmpty)
    #expect(page.consequences[0] == RuleWords.noneSends)
  }

  /// The mode comes first: a bot that only looks things up changes nothing, whatever is signed.
  @Test func theSheetTellsASignedPermissionFromABotThatOnlyLooksThingsUp() throws {
    let does = try shared().onlyReads
    let line = "Only looking things up is the mode of poppy. \(does)"
    let every = Samples.access.replacing(
      "What this turns on:", with: "\(line)\nWhat this turns on:")
    let all = try #require(FullAccessWords(every))
    #expect(all.title == "Bots can do more without asking")
    #expect(all.consequences.contains("Poppy only looks things up. \(does)"))
    #expect(does.contains("still goes to where it looks") && !does.contains("sends nothing"))
    let one = every.replacing(
      "thing_setting full_access:", with: "thing_setting poppy.full_access:")
    let page = try #require(FullAccessWords(one))
    #expect(page.title == "This bot still only looks things up")
    #expect(page.consequences.first == "Nothing changes until you give this bot another mode.")
    #expect(!page.consequences.contains { $0.hasPrefix("This bot can") })
    #expect(page.consequences.contains { $0.hasPrefix("Then this bot can change files") })
    // Without the line of the daemon nothing is held back.
    let free = try #require(
      FullAccessWords(
        Samples.access.replacing(
          "thing_setting full_access:", with: "thing_setting poppy.full_access:")))
    #expect(free.title == "This bot can do more without asking")
  }

  @Test func aBotThatOnlyLooksThingsUpHasNothingTurnedOn() async throws {
    let (demo, workspace) = try await open(.empty)
    let bot = "poppy"
    await demo.daemon.turn {
      $0.bots = [
        BotRecord(slug: bot, name: "Poppy", state: .active, primary: true, spaces: ["personal"])
      ]
    }
    let access = AccessModel(workspace: workspace)
    try await turnedOn(access, workspace)
    #expect(access.isFull(bot) && !access.waitsForMode(bot))
    let mode = Rules.Item(
      kind: "bot_permission", key: "\(bot).mode", value: .string("read_only"))
    await demo.daemon.set { $0.items.append(mode) }
    await access.load()
    #expect(access.isFull(bot) && access.waitsForMode(bot), "it is signed, and it waits")
    #expect(access.onlyReading == [bot] && !access.waitsForMode(nil))
  }

  @Test func aDaemonWithoutTheListOffersNothing() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn { $0.manifest = nil }
    let access = AccessModel(workspace: workspace)
    await access.load()
    #expect(access.rules != nil && access.manifest == nil)
    #expect(try await access.turnOn(nil) == nil)
    #expect(await demo.daemon.seen.allSatisfy { !$0.path.hasPrefix("/policy/pending") })
  }

  /// Nobody signs what the sheet cannot show.
  @Test func anotherTextOrNoneCannotBeSigned() async throws {
    let (_, workspace) = try await open(.empty)
    func change(_ id: String, _ digest: String) -> OwnerBody {
      .policy(
        OwnerPolicy(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: id, diffDigest: digest,
          policyVersion: 3))
    }
    for body in [change("prp_1", sha256Hex("another text")), change("prp_9", sha256Hex("text"))] {
      let model = await sheet(body, workspace)
      guard case .refused = model.content else {
        Issue.record("it was shown")
        continue
      }
      model.end(of: model.reading, isVisible: true)
      #expect(!model.canSign)
    }
    let good = await sheet(change("prp_1", sha256Hex(Samples.ruleDiff)), workspace)
    good.end(of: good.reading, isVisible: true)
    #expect(good.canSign)
  }

  /// The sheet can be open before the link is up. It asks again when the link comes, and does not give up.
  @Test func theSheetWaitsForTheLink() async throws {
    let (demo, workspace) = try await open(.empty)
    await demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !workspace.link.isLive }
    let model = await sheet(
      .policy(
        OwnerPolicy(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: "prp_1",
          diffDigest: sha256Hex(Samples.ruleDiff), policyVersion: 3)), workspace)
    guard case .loading = model.content else {
      Issue.record("it gave up")
      return
    }
    #expect(!model.canSign && model.hint != nil)
    await demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { workspace.link.isLive }
    await model.load()
    model.end(of: model.reading, isVisible: true)
    #expect(model.canSign)
  }

  /// The card of a version that can do more: its button leads to the same signature.
  @Test func theCardOfANewVersionIsSignedAsAChangeOfTheRules() async throws {
    let (demo, workspace) = try await open(.empty)
    let card = Samples().card(
      Samples.proposal(oneLine: "More", Samples.newAccess, fullAccess: true))
    let settings = [(key: "full_access", value: JSONValue.string("newer"))]
    guard case .proposal(let shown) = card.body else { return }
    await demo.daemon.turn {
      _ = $0.wait(for: settings, saying: Samples.newAccess, as: shown.proposalId)
    }
    await demo.daemon.add(card: card)
    try await eventually("the card is here") { try await workspace.store.card(card.id) != nil }
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let actions = stage.catalog.actions(card, CardStatus())
    #expect(actions.map(\.id) == ["keep", "drop"])
    #expect(actions.map { String(localized: $0.title) } == ["Turn on", "Not now"])
    await stage.perform(actions[0].effect, card: card)
    let item = try #require(stage.signing)
    let model = SigningModel(item, workspace: workspace) {}
    await model.load()
    model.end(of: model.reading, isVisible: true)
    await model.sign()
    #expect(model.problem == nil && model.isDone)
    #expect(await demo.daemon.settings.choices["full_access"] == .string("newer"))
    try await eventually("the card is done") {
      try await workspace.store.card(card.id)?.state != .open
    }
  }

  /// What a bot writes into a suggestion makes no button of full access.
  @Test func aSuggestionThatOnlySaysSoIsKeptOrDropped() {
    let card = Samples().card(Samples.proposal(oneLine: "More", Samples.newAccess))
    let actions = Catalog(registrations).actions(card, CardStatus())
    #expect(actions.map { String(localized: $0.title) } == ["Keep", "Decline"])
  }

  @Test func everyLineOfAChangeIsShown() {
    #expect(
      ChangeWords.lines(
        "thing_setting a.b: not set -> \"on\"\nFull access for every bot.\nWhat this turns on:\n• Read\n• Write: all\nEnd."
      )
        == [
          .exact("thing_setting a.b: not set -> \"on\""), .plain("Full access for every bot."),
          .heading("What this turns on:"), .point("Read"),
          .point("Write: all"), .plain("End."),
        ])
    #expect(ChangeWords.isDiff("- Old\n+ New") && !ChangeWords.isDiff(Samples.access))
    // What the signed text says itself is read there. Only what it does not say has sentences beside it.
    #expect(ChangeWords.saysItself(Samples.access))
    #expect(!ChangeWords.saysItself("+ provider_entry work/openai = {}"))
    #expect(!ChangeWords.saysItself("thing_setting a.b: not set -> \"on\""))
  }

  // MARK: Pictures

  private func expectAlike(_ name: String, _ view: some View) {
    let problems = LookPicture.check(view.padding(.vertical, Space.l), name)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  // The kinds of yes that the models brought, each as the daemon writes it.
  nonisolated static let everyModel = """
    provider_entry personal/claude: not set -> {"everyModel":{"acc_1":{}},"trains":"no"} (loosens)
    Personal may use every model of Claude through this sign-in, also those that come later, on your plan.
    You confirm that Claude does not learn from what it gets.
    You have seen that paid extra use is switched off in that plan.
    """
  nonisolated private static let dearest = """
    provider_entry personal/models: not set -> {"allowModels":["second"]} (loosens)
    models.example.com (you call it Kitchen) may answer in Personal.
    Its models: "second".
    Automatic may take Second by itself, for the hardest work.
    """
  nonisolated private static let byUse = """
    provider_entry personal/models: not set -> {"everyModel":{"acc_2":{"upTo":30}}} (loosens)
    models.example.com (you call it Kitchen) may answer in Personal.
    Personal may use every model of models.example.com (you call it Kitchen) through this sign-in, also those that come \
    later, up to 30 dollars for a million tokens, within your limit of 100 dollars a day.
    """

  /// Every line that gets signed is on the page as it opens, whatever the daemon says beside it (BR8-17).
  @Test(arguments: [
    "thing_setting mac_approval_on_host: not set -> \"on\"\nAccepted risk 20: a program that runs as you can approve.",
    "denial prp_9: \"on\" -> \"off\" (loosens)\nTake back: never send mail to mara@example.com.",
    "provider_entry work/openai: not set -> {\"model\":\"m\"} (loosens)",
    "- limit month = 5\n+ limit month = 500",
    Self.everyModel, Self.byUse, Self.dearest,
  ])
  func theExactTextIsOnThePage(text: String) {
    func texts(_ view: some View) -> Int {
      AddedHyphens.look(at: VStack(alignment: .leading) { view }, size: .large).texts
    }
    func page(_ change: String?) -> OwnerPage {
      OwnerPage(
        request: .policy(
          OwnerPolicy(
            expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: "prp_1",
            diffDigest: sha256Hex(text), policyVersion: 3)),
        change: change, words: ["In short"], warning: nil)
    }
    // A page of changed lines has a heading, and one that lets a bot do more says so in a line of its own.
    let own =
      texts(WholeChange(text: text)) + (ChangeWords.isDiff(text) ? 1 : 0)
      + (ChangeWords.loosens(text) ? 1 : 0)
    #expect(own > text.split(separator: "\n").count, "each line, and what stands over them")
    #expect(texts(page(text)) == texts(page(nil)) + own)
  }

  @Test func theSheetOfADoorThatBotsMayOpen() {
    let body = { (choice: OwnerHouseChoice.Choice?, min: Int?, max: Int?, name: String) in
      OwnerBody.houseChoice(
        OwnerHouseChoice(
          expiresAt: 0, epoch: 0, deviceId: "", nonce: "", part: "", name: name, choice: choice,
          min: min, max: max))
    }
    expectAlike(
      "house-choice-sheet",
      VStack(alignment: .leading, spacing: Space.xxl) {
        OwnerPage(
          request: body(.always, nil, nil, "Front door"), change: nil, warning: nil)
        OwnerPage(request: body(.ask, nil, nil, "Front door"), change: nil, warning: nil)
        OwnerPage(request: body(nil, 160, 280, "Heating"), change: nil, warning: nil)
      }
      .padding(.horizontal, Space.page))
  }

  @Test func theSheetOfFullAccess() {
    let body = OwnerBody.policy(
      OwnerPolicy(
        expiresAt: 0, epoch: 0, deviceId: "", nonce: "", pendingId: "prp_1",
        diffDigest: sha256Hex(Samples.access), policyVersion: 3))
    expectAlike(
      "access-sheet",
      VStack(alignment: .leading, spacing: 0) {
        OwnerPage(request: body, change: Samples.access, warning: nil)
      }
      .padding(.horizontal, Space.page))
  }
}
