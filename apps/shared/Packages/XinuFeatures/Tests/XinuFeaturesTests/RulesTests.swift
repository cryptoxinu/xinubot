import Foundation
import Look
import SwiftUI
import Testing
import XinuDemo
import XinuProtocol
import XinuSync
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// The owner's rules on their pages: what is shown, what can be chosen, and what gets signed.
@MainActor @Suite("phone.rules") struct RulesTests {
  @MainActor private struct Open {
    let demo: Demo
    let workspace: Workspace
    let stage: Stage
    let model: RulesModel
    var daemon: FakeDaemon { demo.daemon }
  }

  private func opened(_ bot: Slug?) async throws -> Open {
    let (demo, workspace) = try await open(.scene("quiet"))
    let stage = Stage(host: workspace, catalog: Catalog(registrations))
    let model = RulesModel(
      bot, workspace: workspace, access: AccessModel(workspace: workspace), stage: stage)
    await model.read()
    try #require(model.rules != nil)
    return Open(demo: demo, workspace: workspace, stage: stage, model: model)
  }

  /// The sheet that a change opened, read to its end.
  private func signing(in open: Open) async throws -> SigningModel {
    let item = try #require(open.stage.signing)
    let model = SigningModel(item, workspace: open.workspace) { open.stage.endSigning() }
    await model.load()
    #expect(!model.canSign, "it has not been read")
    model.end(of: model.reading, isVisible: true)
    return model
  }

  private func change(on sheet: SigningModel) -> String? {
    if case .owner(_, let change, _, _) = sheet.content { change } else { nil }
  }

  // MARK: What is shown

  @Test func aBotsPageShowsWhatIsSetForItAndForEvery() async throws {
    let poppy = try await opened("poppy")
    #expect(
      poppy.model.settings.map(\.key) == ["poppy/personal/calendar.delete", "*/work/shell.run"])
    #expect(poppy.model.denials.map(\.bot) == [nil], "the other one is of another bot")
    #expect(poppy.model.rights?.mode == "ask")
    let mara = try await opened("mara")
    #expect(mara.model.settings.map(\.key) == ["*/work/shell.run"])
    #expect(mara.model.denials.count == 2)
    #expect(
      RuleWords.subject(mara.model.denials[0]) == "to offers@shop.example, from me@example.com")
    #expect(RuleWords.subject(mara.model.denials[1]) == "exactly what you refused")
  }

  /// What is signed for a mailbox of a bot, as the Mac takes it: whose it is, and from where only the owner writes.
  @Test func aMailboxOfABotNamesFromWhereOnlyTheOwnerWrites() {
    let none = RulesModel.Owner(bot: "mara", from: [])
    #expect(none.value == .object(["bot": .string("mara"), "from": .array([])]))
    let one = none.turning("me@example.com")
    #expect(RulesModel.Owner(one.value) == one)
    #expect(one.from == ["me@example.com"])
    #expect(one.turning("me@example.com") == none)
    #expect(RulesModel.Owner(.string("mara")) == nil, "it does not say from where")
    #expect(RulesModel.Owner(.null) == nil)
  }

  // MARK: Changing one

  /// The text on the sheet is the one that the Mac wrote down, and it says that the change loosens.
  @Test func aBotGoesFurtherOnlyOnceItIsSigned() async throws {
    let open = try await opened("mara")
    await open.model.change(right: "mode", .string("run_everything"))
    #expect(open.stage.problem == nil)
    #expect(open.model.rights?.mode == "ask", "asked for is not signed")
    let sheet = try await signing(in: open)
    let text = try #require(change(on: sheet))
    #expect(
      text.hasPrefix("bot_permission mara.mode: not set -> \"run_everything\" (loosens)"))
    #expect(ChangeWords.loosens(text))
    await sheet.sign()
    #expect(sheet.problem == nil && sheet.isDone)
    await open.model.read()
    #expect(open.model.rights?.mode == "run_everything")

    await open.model.change(right: "mode", .string("read_only"))
    let back = try await signing(in: open)
    #expect(change(on: back).map(ChangeWords.loosens) == false, "it only takes away")
  }

  @Test func anotherBotBecomesTheFirstInOneChange() async throws {
    let open = try await opened("mara")
    await open.model.change(right: "primary", .bool(true))
    let sheet = try await signing(in: open)
    await sheet.sign()
    #expect(sheet.isDone)
    #expect(await open.daemon.bots.filter(\.primary).map(\.slug) == ["mara"])
  }

  @Test func whatStaysHereHoldsAtOnce() async throws {
    let open = try await opened(nil)
    #expect(!open.model.staysHere("work"))
    await open.model.change("thing_setting", "local_only.work", .bool(true))
    #expect(open.model.staysHere("work") && open.stage.signing == nil, "it only takes away")
    await open.model.change("thing_setting", "local_only.work", .bool(false))
    #expect(open.model.staysHere("work") && open.stage.signing != nil)
  }

  @Test func theNumberOfMessagesADayIsAsked() async throws {
    let open = try await opened(nil)
    #expect(open.model.repliesPerDay == RulesModel.usualReplies)
    await open.model.change("thing_setting", RulesModel.replies, .integer(50))
    let sheet = try await signing(in: open)
    await sheet.sign()
    await open.model.read()
    #expect(open.model.repliesPerDay == 50)
    #expect(
      [0, 1, 5].map(RuleWords.messages) == ["no message", "one message", "up to 5 messages"])
  }

  @Test func aNeverIsTakenBackWithASignature() async throws {
    let open = try await opened("mara")
    let id = open.model.denials[0].id
    await open.model.change("denial", id, .null)
    let sheet = try await signing(in: open)
    #expect(change(on: sheet).map(ChangeWords.loosens) == true)
    await sheet.sign()
    await open.model.read()
    #expect(sheet.isDone && !open.model.denials.contains { $0.id == id })
  }

  /// Rule 15: the signature of one text is never used for another.
  @Test(arguments: [false, true])
  func rulesThatMovedOnAreReadAgain(stalePolicy: Bool) async throws {
    let open = try await opened("mara")
    await open.model.change(right: "mode", .string("run_everything"))
    let sheet = try await signing(in: open)
    let before = sheet.change
    await open.daemon.set { $0.policyVersion += 1 }
    if stalePolicy {
      await open.daemon.turn {
        $0.refusals["/policy/confirm"] = ErrorBody(
          code: .stalePolicy, message: "", retryable: false)
      }
    }
    await sheet.sign()
    #expect(!sheet.isDone && sheet.problem == SigningModel.changedMeanwhile)
    #expect(sheet.change != nil && sheet.change != before, "it was written down anew")
    #expect(!sheet.canSign, "it is read once more")
    #expect(await open.daemon.settings.item("bot_permission", "mara.mode") == nil)
    await open.daemon.turn { $0.refusals["/policy/confirm"] = nil }
    sheet.end(of: sheet.reading, isVisible: true)
    await sheet.sign()
    #expect(sheet.isDone && sheet.problem == nil)
    await open.model.read()
    #expect(open.model.rights?.mode == "run_everything")
    #expect(open.model.rules?.pending.contains { $0.pendingId == before } == false)
  }

  /// Accepting this very change also advances the version. A rejection can precede another edit.
  @Test(
    arguments: [
      ("accepted", 1), ("rejected", 0), ("rejected", 1), ("lapsed", 0), ("lapsed", -1), (nil, 1),
    ] as [(String?, Int)])
  func aMissingChangeIsNotEnoughToAskAgain(state: String?, advance: Int) async throws {
    let open = try await opened("mara")
    await open.model.change(right: "mode", .string("run_everything"))
    let sheet = try await signing(in: open)
    let id = try #require(sheet.change)
    await open.daemon.set {
      $0.waiting.removeAll { $0.id == id }
      $0.policyVersion += advance
    }
    await open.daemon.turn {
      $0.refusals["/policy/confirm"] = ErrorBody(
        code: .conflict, message: "", retryable: false,
        details: state.map { ["state": .string($0)] })
    }
    await sheet.sign()
    let posts = await open.daemon.seen.filter { $0.method == "POST" }
    #expect(posts.count { $0.path == "/policy/pending" } == 1)
    #expect(!posts.contains { $0.path == "/policy/pending/\(id)/decline" })
    guard case .refused = sheet.content else {
      Issue.record("The change was offered again")
      return
    }
    sheet.end(of: sheet.reading, isVisible: true)
    #expect(!sheet.canSign && sheet.change == nil)
  }

  // MARK: The one that asked

  @Test func theDaemonsSentencesNameTheirRules() {
    let two =
      "This goes to a group. (floor.group) Others can read \"Plans\", so this asks. (store.shared)"
    #expect(RuleWords.ids(in: two) == ["floor.group", "store.shared"])
    #expect(
      RuleWords.plain(two) == "This goes to a group. Others can read \"Plans\", so this asks.")
    // The name of a file is not the daemon's.
    let sly = "Others can read \"a. (mode.ask) b\", so this asks. (store.shared)"
    #expect(RuleWords.ids(in: sly) == ["store.shared"])
    #expect(RuleWords.plain(sly) == "Others can read \"a. (mode.ask) b\", so this asks.")
    #expect(RuleWords.ids(in: "It cannot be shown whole, so it can only be refused.").isEmpty)
  }

  /// "Change this rule" on an approval names the bot, the space and the act beside the rule.
  @Test func anApprovalLeadsToItsRule() throws {
    let approval = try verify(Samples().card(Samples().approval()))
    let ask = RuleWords.ask(approval.rule, approval.content)
    #expect(
      ask
        == .rule(
          .init(
            ids: ["mode.ask"], bot: approval.content.bot, space: approval.content.space,
            act: "calendar.create")))
    #expect(RuleWords.ask("Ask before the calendar changes", approval.content) == nil)
  }

  @Test func eachRuleSaysWhereItIsChangedOrWhyNot() {
    #expect(RuleKind("mode.ask") == .rights)
    #expect(RuleKind("floor.always_ask") == .setting)
    #expect(RuleKind("setting.local_only") == .search)
    #expect(RuleKind("floor.first_contact") == .access && RuleKind("ask_first") == .access)
    #expect(RuleKind("full_access.show.kind.new") == .access)
    #expect(RuleKind("tight.untrusted") == .shares && RuleKind("grant.limit") == .shares)
    #expect(RuleKind("denial.den_1") == .refusal)
    #expect(RuleKind("send.replies_per_day") == .count, "the page has the number to choose")
    #expect(
      RuleKind("floor.money")
        == .fixed("No bot can spend real money, with or without your OK."))
    #expect(RuleWords.why("health.stays").contains("Apple Health"))
    #expect(RuleWords.title("health.stays", bot: "Poppy") == "This stays off")
    #expect(
      RuleKind("floor.something_new") == .fixed("This kind of thing always needs your signature."))
  }

  /// Money and locks were once said to ask. No answer of the owner's lets a bot do either.
  @Test func whatStaysOffIsNotSaidToAsk() {
    let asks = RuleWords.eachTime + RuleWords.unlessSigned + RuleWords.withFullAccess
    for word in ["money", "nlock", "alarm", "heat"] {
      #expect(!asks.contains { $0.contains(word) }, "\(word)")
      #expect(RuleWords.off.contains { $0.contains(word) }, "\(word)")
    }
    #expect(RuleWords.offNote.contains("with or without your OK"))
    // An old card and the log still name the rule of money, and what is blocked has its own.
    for id in ["floor.money", "hard.purchase"] {
      #expect(RuleWords.title(id, bot: "Poppy") == "This stays off")
    }
    #expect(RuleWords.title("floor.permanent_delete", bot: "Poppy") == "This always asks you")
  }

  /// A permission answers a first message beforehand, and it answers no deletion for good.
  @Test func whatAPermissionCoversStandsApart() {
    #expect(RuleWords.unlessSigned.contains { $0.contains("somebody new") })
    #expect(!RuleWords.eachTime.contains { $0.contains("somebody new") })
    #expect(RuleWords.eachTime.contains("Deleting for good"))
    #expect(RuleWords.unlessSignedNote(reaches: false).contains("neither is full access"))
    #expect(!RuleWords.unlessSignedNote(reaches: true).contains("neither is full access"))
  }

  @Test func textFromOutsideNamesWhatStillGoesOn() {
    for part in ["asks before", "Undo", "looking something up", "signed a permission"] {
      #expect(RuleWords.outside.contains(part), "\(part)")
    }
  }

  /// Full access is one yes of several, and in this version it is none for a message.
  @Test func fullAccessIsToldFromAPermissionAndAMode() {
    func said(_ id: String, isFull: Bool = false, reaches: Bool = false) -> String {
      RuleWords.access(id, isFull: isFull, reaches: reaches)
    }
    for isFull in [false, true] {
      let message = said("floor.first_contact", isFull: isFull)
      #expect(message.contains("sends no messages in this version"))
      #expect(message.contains("waits for your OK, unless a permission that you signed covers it"))
    }
    #expect(said("full_access.show.kind.new", reaches: true).contains("you choose who hears"))
    #expect(said("floor.invitation", reaches: true).contains("invites nobody"))
    #expect(said("floor.invitation", reaches: true).contains("your own message told the bot"))
    #expect(said("full_access.asks.new", isFull: true).contains("more than you signed for"))
    for id in ["ask_first", "unattended_cap"] {
      #expect(said(id).contains("mode") && said(id).contains("With full access most work"))
      #expect(!said(id, isFull: true).contains("more than you signed for"), "that is another rule")
    }
    #expect(RuleWords.noMessages.hasPrefix(RuleWords.noneSends))
    #expect(RuleWords.besideFullAccess.contains("its own mode or another permission"))
  }

  @Test func theClosestSettingOfAnActStandsFirst() async throws {
    let open = try await opened("poppy")
    let run = RuleAsk.Rule(
      ids: ["setting.block"], bot: "poppy", space: "work", act: "shell.run")
    #expect(open.model.settings(for: run).map(\.key) == ["*/work/shell.run"])
    let home = RuleAsk.Rule(
      ids: ["setting.block"], bot: "poppy", space: "personal", act: "shell.run")
    #expect(open.model.settings(for: home).isEmpty, "that one is for Work")
  }

  /// The setting of a tool of an outside service stands with what was signed of the tool, and changes nothing else of it.
  @Test func theSettingOfAnOutsideToolIsFoundAndChanged() async throws {
    let open = try await opened("poppy")
    let key = "mcp:tickets:add.many"
    let signed: JSONObject = [
      "toolDigest": .string("d1"), "localSummary": .string("Adds tickets"),
      "description": .string("Adds many."), "readsPrivate": .bool(false),
      "setting": .string("always_ask"),
    ]
    let item = Rules.Item(
      kind: "thing_setting", key: key, value: .object(signed),
      words: "Your bots need your OK each time to use add.many of tickets")
    await open.daemon.set { $0.items.append(item) }
    await open.model.read()
    let asked = RuleAsk.Rule(
      ids: ["floor.always_ask"], bot: "poppy", space: "work", act: "\(key).call")
    let found = try #require(open.model.settings(for: asked).first)
    #expect(open.model.settings(for: asked).map(\.key) == [key])
    #expect(RuleWords.chosen(in: found) == .string("always_ask"))
    var free = signed
    free["setting"] = nil
    #expect(RuleWords.value(of: found, choosing: .null) == .object(free))
    free["setting"] = .string("block")
    #expect(RuleWords.value(of: found, choosing: .string("block")) == .object(free))
    #expect(RuleWords.act("\(key).call") == RuleWords.act(key, "call"))
    let other = RuleAsk.Rule(
      ids: ["floor.always_ask"], bot: "poppy", space: "work", act: "mcp:tickets:drop.call")
    #expect(open.model.settings(for: other).isEmpty)
  }

  #if os(macOS)
    @Test func thePageOfAnOutsideToolDoesNotSayThatItsRuleIsGone() async throws {
      let open = try await opened("poppy")
      let item = Rules.Item(
        kind: "thing_setting", key: "mcp:tickets:add",
        value: .object(["toolDigest": .string("d1"), "setting": .string("always_ask")]),
        words: "Your bots need your OK each time to use add of tickets")
      await open.daemon.set { $0.items.append(item) }
      let roster = RosterModel(workspace: open.workspace)
      await roster.access.load()
      let page = RulePage(
        .rule(
          .init(
            ids: ["floor.always_ask"], bot: "poppy", space: "work", act: "mcp:tickets:add.call")),
        roster: roster, stage: open.stage, go: { _ in })
      let words = Heard(page).words.joined(separator: "\n")
      #expect(words.contains("needs my OK each time"))
      #expect(!words.contains("You have taken this back since"))
    }

    @Test func theFloorCannotBeChanged() async throws {
      let open = try await opened("poppy")
      let roster = RosterModel(workspace: open.workspace)
      let page = RulePage(
        .rule(.init(ids: ["floor.money"], bot: "poppy", space: "work", act: "shell.run")),
        roster: roster, stage: open.stage, go: { _ in })
      let words = Heard(page).words.joined(separator: "\n")
      #expect(words.contains("This stays off"))
      #expect(words.contains("No bot can spend real money, with or without your OK."))
      #expect(!words.contains("asks you"))
      #expect(words.contains("There is nothing to choose here."))
      #expect(open.stage.signing == nil)
      #expect(await !open.daemon.seen.contains { $0.path == "/policy/pending" })
    }

    /// The owner reads this page one tap before they sign.
    @Test(arguments: [nil, "poppy"] as [Slug?])
    func thePageOfFullAccessTellsWhatAsksFromWhatIsOff(bot: Slug?) async throws {
      let open = try await opened(bot)
      let roster = RosterModel(workspace: open.workspace)
      await roster.access.load()
      try #require(roster.access.rules != nil)
      let page = AccessContent(
        bot: bot, roster: roster, stage: open.stage, go: { _ in }, act: { _ in })
      let words = Heard(page).words.joined(separator: "\n")
      let asks = try #require(words.range(of: "Still asks with full access"))
      let off = try #require(words.range(of: "Stays off"))
      #expect(asks.lowerBound < off.lowerBound)
      let above = words[asks.lowerBound..<off.lowerBound]
      let below = words[off.lowerBound...]
      for line in RuleWords.off {
        #expect(below.contains(line) && !above.contains(line), "\(line)")
      }
      for line in RuleWords.withFullAccess { #expect(above.contains(line), "\(line)") }
      #expect(above.contains(RuleWords.outside) && above.contains(RuleWords.besideFullAccess))
      #expect(!words.contains("shows you these first"))
    }

    /// Before it is signed, while it holds, and when a newer version can do more: each says for whom it changes nothing.
    @Test func thePageOfFullAccessNamesTheBotsThatOnlyLookThingsUp() async throws {
      let open = try await opened("poppy")
      let mode = Rules.Item(kind: "bot_permission", key: "poppy.mode", value: .string("read_only"))
      await open.daemon.set { $0.items.append(mode) }
      let roster = RosterModel(workspace: open.workspace)
      await roster.access.load()
      let manifest = try #require(roster.access.manifest)
      let all = "It changes nothing for Poppy, set to only look things up."
      let own = "full access changes nothing until you give it another mode"
      func heard(_ bot: Slug?) -> String {
        let page = AccessContent(
          bot: bot, roster: roster, stage: open.stage, go: { _ in }, act: { _ in })
        return Heard(page).words.joined(separator: "\n")
      }
      #expect(!roster.access.isFull(nil))
      #expect(heard(nil).contains(all) && heard("poppy").contains(own), "the offer")
      for (signed, isNews) in [(manifest, false), ("older", true)] {
        let on = JSONValue.object(["choice": .string("on"), "manifest": .string(signed)])
        await open.daemon.set { $0.choices["full_access"] = on }
        await roster.access.load()
        #expect(roster.access.isFull(nil) && roster.access.hasNews(nil) == isNews)
        #expect(heard(nil).contains(all), "\(signed)")
        #expect(heard("poppy").contains("Poppy only looks things up"))
      }
    }

    @Test func thePageOfAMessageSaysWhatElseCanLetItGo() async throws {
      let open = try await opened("poppy")
      let roster = RosterModel(workspace: open.workspace)
      await roster.access.load()
      let page = RulePage(
        .rule(.init(ids: ["floor.first_contact"], bot: "poppy", space: "work", act: "mail.send")),
        roster: roster, stage: open.stage, go: { _ in })
      let words = Heard(page).words.joined(separator: "\n")
      #expect(words.contains("Full access sends no messages in this version."))
      let waits = "Such a message waits for your OK, unless a permission that you signed covers it."
      #expect(words.contains(waits))
      #expect(!words.contains("Without it you see each message first"))
    }
  #endif

  // MARK: A new permission

  @Test func aNewPermissionNamesOnePersonOrOneSite() {
    var wish = Allowance(bot: "mara", space: "personal")
    #expect(!wish.tainted && !wish.disclosure && wish.draft == nil)
    wish.person = " Lena@Example.com "
    #expect(wish.draft == nil, "from which account is not said")
    wish.account = "acc_1"
    let person = wish.draft?.add?.first
    #expect(
      person?.subject
        == .contact(ContactSubject(account: "acc_1", handle: "lena@example.com")))
    #expect(person?.covers == [.firstContact], "a new conversation is part of what is said")
    #expect(
      wish.reach
        == "This covers every conversation with lena@example.com, also new ones, and nobody else.")
    for two in ["a@example.com, b@example.com", "Lena <lena@example.com>", "a@b@c"] {
      #expect(Allowance.handle(two) == nil, "\(two)")
    }
    wish.whom = .site
    wish.site = "Shop.example/cart?x=1"
    let site = wish.draft?.add?.first
    #expect(site?.subject == .site(SiteSubject(origin: "https://shop.example")))
    #expect(site?.coversTainted == false && site?.coversDisclosure == false)
    #expect(wish.draft?.everyday == true && wish.draft?.bot == "mara")
    #expect(Allowance.origin("https://shop.example:8443/a") == "https://shop.example:8443")
    for bad in ["", "shop", "http://shop.example", "https://me@shop.example", "a b.example"] {
      #expect(Allowance.origin(bad) == nil, "\(bad)")
    }
  }

  @Test func aNewPermissionIsSignedAndEnds() async throws {
    let open = try await opened("mara")
    var wish = Allowance(whom: .site, bot: "mara", space: "personal")
    wish.site = "shop.example"
    wish.tainted = true
    let first = try await open.workspace.draw(try #require(wish.draft))
    // The same list, looked at a second time after a change: it is one that waits, not two.
    wish.site = "books.example"
    var again = try #require(wish.draft)
    again.pendingId = first.id
    let drawn = try await open.workspace.draw(again)
    #expect(drawn.id == first.id)
    #expect(await open.daemon.drafts.count == 1)
    let grant = try #require(drawn.fresh.first?.grant)
    #expect(grant.coversTainted && !grant.coversDisclosure)
    #expect(grant.subject == .site(SiteSubject(origin: "https://books.example")))
    await open.stage.perform(.sign(.mandate([drawn])), card: nil)
    let sheet = try await signing(in: open)
    await sheet.sign()
    #expect(sheet.isDone && sheet.problem == nil)
    await open.model.read()
    let mine = open.model.access.grants(of: "mara")
    #expect(mine.map(\.id) == [grant.grantId])
    _ = try await open.model.access.end(mine[0])
    #expect(open.model.access.grants(of: "mara").isEmpty)
  }

  // MARK: How it looks

  @Test func howItLooks() async throws {
    let open = try await opened(nil)
    let roster = RosterModel(workspace: open.workspace)
    let follow = Task { await roster.follow() }
    defer { follow.cancel() }
    await roster.access.load()
    try await eventually("the bots") { !roster.faces.isEmpty }
    let rows = VStack(alignment: .leading, spacing: 0) {
      ForEach(open.model.settings) { SettingRow(item: $0, model: open.model) }
      DenialRows(denials: open.model.denials, model: open.model, roster: roster)
    }
    let problems = LookPicture.check(rows.padding(.vertical, Space.l), "rules", hasMenu: true)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
