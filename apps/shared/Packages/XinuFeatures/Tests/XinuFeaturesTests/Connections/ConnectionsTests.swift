import Foundation
import SwiftUI
import Synchronization
import Testing
import XinuCards
import XinuCardsTesting
import XinuDemo
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The page on a whole app and a daemon that answers as the real one does.
@MainActor
struct ConnectionsScene {
  let demo: Demo
  let workspace: Workspace
  let stage: Stage
  let model: ConnectionsModel

  init(_ rows: [ConnectionView]? = nil, in scenario: Demo.Scenario = .empty) async throws {
    (demo, workspace) = try await open(scenario)
    if let rows { demo.connections.turn { $0.rows = rows } }
    stage = Stage(host: workspace, catalog: Catalog(registrations))
    model = ConnectionsModel(host: workspace)
    await model.load()
  }

  func flow(
    _ page: ConnectionFlow.Page, id: AccountId? = nil,
    clock: any Clock<Duration> = ContinuousClock()
  ) -> ConnectionFlow {
    // Tests run beside each other, so each has a way back of its own.
    ConnectionFlow(page, id: id, model: model, stage: stage, ports: [0], clock: clock)
  }

  func outcome(_ outcome: DemoConnections.Outcome) {
    demo.connections.turn { $0.outcome = outcome }
  }

  func asked(_ path: String) async -> [Seen] {
    await demo.daemon.seen.filter { $0.path.hasSuffix(path) && $0.method != "GET" }
  }
}

typealias Seen = FakeDaemon.Seen

/// Its time stands still. A wait is noted, and is over when the test says so, however slow the machine is.
private final class HeldClock: Clock {
  let now = ContinuousClock.now
  let minimumResolution = Duration.zero
  private let noted = Mutex<[Duration]>([])
  private let until: @Sendable () async throws -> Void
  var waits: [Duration] { noted.withLock { $0 } }

  init(until: @escaping @Sendable () async throws -> Void = {}) { self.until = until }

  func sleep(until deadline: ContinuousClock.Instant, tolerance: Duration?) async throws {
    noted.withLock { $0.append(now.duration(to: deadline)) }
    try await until()
  }
}

@MainActor @Suite struct ConnectionsTests {
  private typealias Words = ConnectionWords

  // MARK: Words

  /// The table of lane L36, word by word.
  @Test func everySentenceIsAsAgreed() {
    let google = DemoConnections.google(.once)
    let can = ConnectionCan(
      reads: ["your mail", "your calendar"], asks: ["sends mail", "changes your calendar"])
    let first = "It asks you before it sends mail or changes your calendar."
    #expect(Words.reads(can) == "Xinu Bot will read your mail and calendar. \(first)")
    // The same words once it works.
    #expect(Words.reads(can, works: true) == "Xinu Bot reads your mail and calendar. \(first)")
    #expect(Words.asksFirst(can.asks) == first)
    #expect(
      Words.reads(ConnectionCan(reads: ["your notes"], asks: []))
        == "Xinu Bot will read your notes."
    )
    #expect(
      Words.leftBehind("Google")
        == "What your bots read at Google is still here: in talks, notes and memory.")
    #expect(
      Words.removal("Google", "sam@example.com")
        == "Your bots lose sam@example.com at once, and Xinu Bot ends its access at Google. What they have read stays."
    )
    #expect(Words.connect(to: "work") == "Connect for Work")
    #expect(Words.connect(to: "personal") == "Connect for Personal")
    #expect(
      Words.setup(google)
        == "Google needs about 15 minutes of set-up once, in Google’s developer console. After that, connecting is one sign-in."
    )
    #expect(Words.setup(DemoConnections.google(.done)) == nil)
    var lasting = google
    lasting.signInLasts = 90
    #expect(Words.lasts(lasting) == "Google asks you to sign in again about every 90 days.")
    #expect(Words.step(2, 5, "Press Create.") == "Step 2 of 5. Press Create.")
    #expect(
      Words.administrator == "Your administrator has to allow this. Send them this request.")
    #expect(
      Words.notAllowed("Google", "Calendar") == "Google did not allow calendar. The rest works.")
    #expect(
      Words.notAllowedNow("Google", "Calendar")
        == "Google did not allow calendar this time. Nothing was changed.")
    #expect(
      Words.unknown("Google", "Calendar")
        == "Xinu Bot could not tell whether Google allows calendar. Calendar stays off.")
    #expect(Words.more("Google", "Calendar") == "Google can do calendar too.")
    #expect(
      Words.partRemoved("Google", "Calendar")
        == "Calendar removed. Google still lists that access until you remove the whole connection."
    )
    #expect(Words.resuming("Google") == "Resuming lets Xinu Bot read Google again.")
    #expect(Words.chooseOn("Mac") == "Choose on your Mac.")
    #expect(Words.notFinished == "Not finished. Nothing is connected yet.")
    #expect(Words.tooLong == "That took too long, so Xinu Bot did not use it.")
    #expect(Words.finishedOn("phone") == "Finished on your phone.")
    #expect(Words.unanswered == "The sign-in was not finished.")
    #expect(Words.noWayBack("Google").hasSuffix("Close your other apps, then try again."))
    #expect(!Words.noWayBack("Google").contains("on your Mac"))
    #expect(Words.removing("Google") == "Removing. Ending access at Google.")
    #expect(Words.connected("a@x.example", "Lunch") == "Connected. a@x.example. Latest: Lunch.")
    #expect(
      Words.ahead("Google", "Friday 1 January")
        == "Google will ask you to sign in again on Friday 1 January. Do it now to avoid a gap.")
  }

  @Test(arguments: [
    ("expired", "Google signed Xinu Bot out. Sign in to carry on."),
    ("revoked", "Access to Google was removed at Google. Sign in to connect again."),
    ("denied_by_owner", "You cancelled. Nothing was changed."),
    ("more_access_needed", "Google needs one more permission before Xinu Bot sends mail."),
    (
      "admin_must_approve",
      "Your organisation has to allow Xinu Bot first. Waiting for your administrator."
    ),
    ("already_connected", "a@x.example is already connected here."),
    (
      "setup_incomplete",
      "Google only accepts that setup for a@x.example. This account needs its own, once."
    ),
    ("client_not_accepted", "Google did not accept Xinu Bot. Nothing was connected."),
    ("not_supported", "Google cannot be connected from here yet."),
    (
      "issuer_changed",
      "Google changed where it signs people in. Xinu Bot stopped until you have looked."
    ),
    ("not_available", "Google is not available right now. Nothing was changed."),
    ("server_unreachable", "Google has not answered since 9:12. Xinu Bot keeps trying."),
    ("turned_away", "Google has let nobody in since 9:12. Xinu Bot keeps trying."),
    ("key_missing", "Google needs a key."),
    ("key_rejected", "Google did not accept that key."),
    ("restore_not_proven", "Finish the backup step first. Then connect your accounts."),
    (
      "drill_overdue",
      "Test your backup once, then add more accounts. Nothing on your Mac is replaced by the test."
    ),
    ("host_permission", "Click Grant once in Xinu Host, at the Mac."),
    ("no_server", "There is no MCP server at this address. Look at the address again."),
    ("moved", "This address leads to www.example.com. Add that one if you trust it."),
    ("bad_answer", "Google answers in a way that Xinu Bot cannot read."),
    (
      "interrupted",
      "Xinu Bot stopped while it was connecting Google, so it did not try again by itself."
    ),
    (
      "folder_closed",
      "Google needs a folder that is not open to it. If you took it back or shared it again, remove Google and add it again. If not, try again."
    ),
    (
      "files_changed",
      "The files of Google on your Mac are not those that you signed, so it is off. Remove it and add it again."
    ),
  ]) func everyReasonHasItsSentence(reason: String, sentence: String) {
    var about = Words.About(service: "Google", account: "a@x.example", ask: "sends mail")
    about.since = "9:12"
    about.leadsTo = "www.example.com"
    #expect(Words.reason(reason, about) == sentence)
  }

  /// An app on the owner's Mac has no page to sign in at, and Xinu Host has nothing to grant.
  @Test func whatIsOnTheMacIsPutRightThere() {
    var about = Words.About(service: "Notes")
    about.isOnMac = true
    #expect(
      Words.reason("host_permission", about)
        == "macOS does not let Xinu Bot into Notes. On that Mac open System Settings, Privacy & Security, Automation, and turn on Notes under Xinu Bot."
    )
    #expect(
      Words.reason("setup_incomplete", about)
        == "Notes may have moved to another Mac, or an account or folder is missing. Check your choices again."
    )
    #expect(
      Words.reason("server_unreachable", about)
        == "Notes could not be reached on your Mac. Wake it, open Xinu Bot there, and try again.")
  }

  @Test func notesWaitForTheOwnersChoiceBeforeTheFirstSignature() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("apple_notes"))
    await flow.connect(to: "personal")
    #expect(!flow.isDone)
    #expect(flow.row?.pendingId == nil)
    #expect(await scene.asked("/policy/pending").isEmpty)
    let id = try #require(flow.id)
    let seen = await scene.demo.daemon.seen
    #expect(seen.contains { $0.path == "/accounts?choices=\(id)" })
    let again = scene.flow(.detail, id: id)
    await again.repair()
    #expect(!again.isDone)
    #expect(again.page == flow.page)
    #expect(await scene.asked("/policy/confirm").isEmpty)
  }

  /// What the owner chose before the first signature is exactly what comes into force.
  @Test func notesAreFoundOnTheMacAndThenOnlySigned() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("apple_notes"))
    let service = try #require(flow.service)
    let setup = "Your Mac needs about 1 minute for setup."
    let open = "Keep Xinu Bot open on the Mac where you use Notes."
    #expect(Words.setup(service) == "\(setup) \(open)")
    #expect(Words.before(service).first == "\(setup) \(open)")
    #expect(
      flow.waitingWords == "Looking for Notes on your Mac. If macOS asks, choose Allow there.")
    await flow.connect(to: "personal")
    #expect(flow.page == .notes && !flow.isDone)
    let id = try #require(flow.id)
    flow.notes?.toggleAccount("office")
    flow.notes?.toggleFolder("work")
    flow.notes?.toggleAccount("cloud")
    flow.notes?.toggleFolder("house")
    flow.notes?.toggleAccount("office")
    flow.notes?.toggleFolder("house")
    await flow.signNotes()
    #expect(await scene.asked("/policy/pending").isEmpty, "no folder is not all folders")
    flow.notes?.toggleFolder("house")
    await flow.signNotes()
    #expect(flow.isDone, "the sheet makes room for the one that signs")
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    guard case .owner(let body)? = scene.stage.signing?.request, case .policy = body else {
      Issue.record("something else is signed")
      return
    }
    #expect(await scene.asked("/reauth").count == 1, "nobody pressed Check")
    try await scene.workspace.submit(body, reason: "Confirm")
    await scene.model.load()
    let items = scene.demo.connections.turn { $0.rules.items }
    let item = try #require(items.first { $0.key == "notes.\(id).read" })
    let expected: JSONValue = .object([
      "v": .integer(1),
      "mac": .object(["id": .string("desk"), "name": .string("Desk")]),
      "accounts": .array([.object(["id": .string("cloud"), "name": .string("iCloud")])]),
      "folders": .array([.object(["id": .string("house"), "name": .string("House")])]),
    ])
    #expect(item.value == expected)
    #expect(flow.row?.words == .working && flow.row?.label == "On Desk")
    #expect(flow.row?.pendingId == nil)
    #expect(await scene.asked("/policy/confirm").count == 1)
    #expect(await scene.asked("/oauth/start").isEmpty)
  }

  @Test func whatStandsInTheWayOnTheMacIsSaidAndLookedAtAgain() async throws {
    let scene = try await ConnectionsScene()
    let asks = "macOS on Desk asks whether Xinu Bot may use Notes. Choose Allow there."
    scene.demo.connections.turn { $0.missingOnMac = asks }
    let flow = scene.flow(.service("apple_notes"))
    await flow.connect(to: "personal")
    #expect(flow.page == .guide && flow.missing == asks && !flow.isDone)
    scene.demo.connections.turn { $0.missingOnMac = nil }
    await flow.check()
    #expect(flow.page == .notes && !flow.isDone)
    // Whoever closes the sheet unsigned finds the choices again at the row.
    let again = scene.flow(.detail, id: flow.id)
    await again.repair()
    #expect(again.page == .notes && !again.isDone)
    again.notes?.toggleAccount("cloud")
    again.notes?.toggleAll()
    await again.signNotes()
    #expect(again.isDone)
    let pending = scene.demo.connections.turn { $0.rules.pending }
    let item = try #require(pending.first?.items?.first)
    guard case .object(let value) = item.value else {
      Issue.record("No Notes scope")
      return
    }
    #expect(value["folders"] == nil)
    #expect(
      value["accounts"] == .array([.object(["id": .string("cloud"), "name": .string("iCloud")])]))
  }

  @Test func notesRepairDoesNotTurnMissingFoldersIntoEveryFolder() async throws {
    let scene = try await ConnectionsScene()
    let first = scene.flow(.service("apple_notes"))
    await first.connect(to: "personal")
    let id = try #require(first.id)
    scene.demo.connections.turn { state in
      state.rows[0].words = .needsYou
      state.rows[0].reason = "setup_incomplete"
      state.conversations[id] = [
        ConnectionChoice(id: "desk", title: "Desk", kind: "mac_partial"),
        ConnectionChoice(id: "cloud", title: "iCloud", kind: "account", access: .read),
        ConnectionChoice(id: "house", title: "House", kind: "folder:cloud"),
        ConnectionChoice(id: "office", title: "Office", kind: "account"),
      ]
    }
    await scene.model.load()
    let repair = scene.flow(.detail, id: id)
    await repair.repair()
    #expect(repair.page == .notes)
    #expect(repair.notes?.selectedAccounts == ["cloud"])
    repair.notes?.toggleAll()
    await repair.signNotes()
    #expect(!repair.isDone)
    #expect(await scene.asked("/policy/pending").isEmpty)
    repair.notes?.toggleFolder("house")
    #expect(repair.notes?.canGoOn == false)
    await repair.signNotes()
    #expect(!repair.isDone)
    #expect(await scene.asked("/policy/pending").isEmpty)
    #if os(macOS)
      let words = Heard(NotesPage(flow: repair)).words.joined(separator: " ")
      #expect(words.contains("The Mac sent only part of the list"))
      #expect(!words.contains("Choose at least one folder"))
      #expect(!words.contains("No folders were found"))
    #endif
    scene.demo.connections.turn { state in
      state.conversations[id] = [
        ConnectionChoice(id: "desk", title: "Desk", kind: "mac"),
        ConnectionChoice(id: "cloud", title: "iCloud", kind: "account", access: .read),
        ConnectionChoice(id: "house", title: "House", kind: "folder:cloud"),
        ConnectionChoice(id: "office", title: "Office", kind: "account"),
      ]
    }
    await repair.check()
    #expect(repair.notes?.selectedFolders.isEmpty == true)
    repair.notes?.toggleFolder("house")
    await repair.signNotes()
    #expect(repair.isDone)
    let pending = scene.demo.connections.turn { $0.rules.pending }
    let item = try #require(pending.first?.items?.first)
    guard case .object(let value) = item.value else {
      Issue.record("No Notes scope")
      return
    }
    #expect(
      value["folders"] == .array([.object(["id": .string("house"), "name": .string("House")])]))
    #expect(
      value["accounts"] == .array([.object(["id": .string("cloud"), "name": .string("iCloud")])]))
  }

  /// Nobody keeps trying what never worked.
  @Test func aServerThatNeverAnsweredIsTriedByTheOwner() {
    var about = Words.About(service: "Lists")
    about.isNew = true
    #expect(
      Words.reason("server_unreachable", about) == "Lists does not answer. Try it again later.")
    #expect(
      Words.reason("turned_away", about) == "Lists lets nobody in for now. Try it again later.")
    // It signs people in elsewhere now, and nothing of the owner went there.
    #expect(
      Words.reason("issuer_changed", about)
        == "Lists is not available right now. Nothing was changed.")
  }

  @Test func aKeyThatWorksStaysAndSeveralValuesArePlural() {
    var about = Words.About(service: "Lists")
    about.keeps = true
    #expect(
      Words.reason("key_rejected", about)
        == "Lists did not accept that key. The old one stays in use.")
    about.hasEntries = true
    about.keeps = false
    #expect(Words.reason("key_rejected", about) == "Lists did not accept these.")
    about.wants = ["Address", "App password"]
    #expect(Words.reason("key_missing", about) == "Lists needs your address and app password.")
  }

  @Test func eachChoiceSaysWhereTheAccountGoes() {
    let row = DemoConnections.connected("acc_1", "a@x.example")
    var asked = SignInAnswer(status: .pendingIdentity, why: .space, shown: "b@firm.example")
    var choice = Words.Choice(asked, row: row)
    #expect(choice.question == "b@firm.example looks like a work account. Where should it go?")
    #expect([choice.move, choice.keep] == ["Move to Work", "Keep in Personal"])

    // It is connected in Personal already, and was now added to Work.
    asked.takenIn = "personal"
    choice = Words.Choice(asked, row: DemoConnections.connected("acc_2", "Google", space: "work"))
    #expect(
      choice.question
        == "b@firm.example is already connected in Personal. Moving it to Work ends that connection and what its bots may do."
    )
    #expect([choice.move, choice.keep] == ["Move to Work", "Keep in Personal"])

    choice = Words.Choice(
      SignInAnswer(status: .pendingIdentity, why: .otherAccount, shown: "b@x.example"), row: row)
    #expect(
      choice.question
        == "That was b@x.example. This connection is a@x.example, and it stays as it is.")
    #expect([choice.move, choice.keep] == ["Add b@x.example", "Keep only a@x.example"])
  }

  // MARK: Connecting

  /// A closed window is no answer: the page of the service may have shown an error that leads nowhere.
  @Test func aClosedWindowIsNotCalledACancelling() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.closed)
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    guard case .unanswered = flow.page else {
      Issue.record("it says something else")
      return
    }
    #expect(await scene.asked("/oauth/finish").isEmpty)
    #expect(scene.model.connected.isEmpty)
    #expect(scene.model.unfinished.count == 1)

    // Once more, and this time it works.
    scene.outcome(.granted)
    await flow.signInOnceMore()
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
  }

  /// A page whose name can pass for another one is not opened before the owner looked at it.
  @Test func aPageWithStrangeLettersIsLookedAtFirst() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { $0.signInPage = "https://signin.ex\u{0430}mple.com/authorize" }
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    guard case .strange(let site) = flow.page else {
      Issue.record("the page was opened")
      return
    }
    #expect(site.mark == .mixed && scene.model.connected.isEmpty)
    #expect(await scene.asked("/oauth/finish").isEmpty)
    await flow.insist(on: site)
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
  }

  @Test func whoeverLeavesAnOpenSignInEndsIt() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.closed)
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    flow.close()
    flow.closed()
    try await eventually("the daemon knows") { await !scene.asked("/oauth/finish").isEmpty }
    let finish = try #require(await scene.asked("/oauth/finish").last)
    #expect(String(decoding: finish.body, as: UTF8.self).contains(#""error":"closed""#))
    #expect(scene.model.unfinished.first?.reason == nil)
  }

  /// The page of an organisation that says no does not lead back, so the owner says it here.
  @Test func anOrganisationThatSaidNoIsAskedByARequest() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.closed)
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    await flow.organisationRefused()
    guard case .trouble(let trouble) = flow.page, case .administrator(let parts) = trouble.act
    else {
      Issue.record("no way on")
      return
    }
    #expect(parts.map(\.name) == ["Calendar"])
    let finish = try #require(await scene.asked("/oauth/finish").last)
    #expect(String(decoding: finish.body, as: UTF8.self).contains("admin_consent_required"))
    // The administrator has allowed it since.
    scene.outcome(.granted)
    await flow.signInOnceMore()
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
  }

  /// The service signed the owner in with the account of its browser, without asking.
  @Test func anotherAccountCanBeUsedAfterAll() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com") {
        ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .signIn)
      }
    ])
    scene.outcome(.choice(.otherAccount, shown: "alex@example.com", takenIn: nil))
    let flow = scene.flow(.detail, id: "acc_1")
    await flow.repair()
    guard case .choice = flow.page else {
      Issue.record("nothing is asked")
      return
    }
    scene.outcome(.granted)
    await flow.signInOnceMore()
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    #expect(scene.demo.connections.turn { $0.pages } == 2)
    #expect(scene.demo.connections.turn { $0.rows.count } == 1)
  }

  /// Nobody finds out after the set-up that an administrator has to be asked, and nobody at home reads of one.
  @Test func anAccountAtWorkIsToldWhomItNeedsFirst() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("microsoft"))
    let service = try #require(flow.service)
    #expect(service.workNote?.contains("administrator") == true)
    await flow.connect(to: "work")
    #expect(flow.page == .work("microsoft"))
    #expect(await scene.asked("/accounts").isEmpty)
    await flow.connect(to: "work")
    #expect(flow.page == .guide)
    #expect(flow.row?.space == "work")

    let home = scene.flow(.service("microsoft"))
    await home.connect(to: "personal")
    #expect(home.page == .guide)
    let google = scene.flow(.service("google"))
    #expect(google.service?.workNote == nil)
    #expect(google.service?.note?.contains("has not checked this app") == true)
  }

  @Test func aPartThatWasTakenOutIsNotAskedFor() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("google"))
    flow.leftOut = ["google-calendar"]
    await flow.connect(to: "work")
    #expect(flow.row?.parts?.map(\.service) == ["gmail"])
    #expect(flow.row?.canAdd == ["google-calendar"])
    #expect(flow.row?.space == "work")
    await flow.add(part: "google-calendar")
    #expect(flow.row?.parts?.map(\.words) == ["working", "working"])
  }

  @Test func whatTheServiceLeftOutIsSaidOnce() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.withoutLastPart)
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    await scene.model.load()
    let trouble = try #require(PartTrouble.all(flow).first)
    #expect(trouble.sentence == "Google did not allow calendar. The rest works.")
    #expect(trouble.act == "Allow at Google")
    await trouble.help(flow)
    #expect(PartTrouble.all(flow).isEmpty)
  }

  /// "Allow" brings back what a part could do. That bots may change files is a choice of its own.
  @Test func allowingNeverLetsBotsEdit() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    scene.demo.connections.turn { state in
      for at in state.rows.indices {
        guard let last = state.rows[at].parts?.indices.last else { continue }
        state.rows[at].parts?[last].edits = .off
        state.rows[at].parts?[last].words = "working"
      }
    }
    await scene.model.load()
    let part = try #require(flow.row?.parts?.last?.id)
    func uses() async -> [Bool] {
      await scene.asked("/\(part)/oauth/start").map {
        String(decoding: $0.body, as: UTF8.self).contains("read_write")
      }
    }
    await flow.allow(part)
    #expect(await uses() == [false])
    // The owner wants it, the service says no, and the owner tries that once more.
    await flow.letEdit(part, true)
    await flow.allow(part)
    #expect(await uses() == [false, true, true])
    // The owner has switched it off since, so nothing asks for it again.
    await flow.letEdit(part, false)
    await flow.allow(part)
    #expect(await uses() == [false, true, true, false])
  }

  @Test func aGuardLetsNothingBegin() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { $0.guardReason = "restore_not_proven" }
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    // Nothing leads to Backup before that page is built, so no button says so.
    #expect(
      flow.page
        == .trouble(
          .init(
            sentence: "Finish the backup step first. Then connect your accounts.", act: nil)))
    #expect(await scene.asked("/oauth/start").isEmpty)
  }

  @Test func theOwnerChoosesBeforeAnythingChanges() async throws {
    for (choice, space) in [(SignInChoice.move, "work"), (.keep, "personal")] {
      let scene = try await ConnectionsScene()
      scene.outcome(.choice(.space, shown: "sam@firm.example", takenIn: nil))
      let flow = scene.flow(.service("google"))
      await flow.connect(to: "personal")
      guard case .choice(let asked) = flow.page else {
        Issue.record("nothing is asked")
        return
      }
      #expect(asked.shown == "sam@firm.example")
      #expect(flow.row?.words == .notFinished)
      await flow.choose(choice)
      await scene.model.load()
      #expect(flow.row?.space == space)
      #expect(flow.row?.words == .working)
    }
  }

  @Test func anAdministratorCanBeAskedAndPassedBy() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.refused("admin_must_approve"))
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "work")
    guard case .trouble(let trouble) = flow.page, case .administrator(let parts) = trouble.act
    else {
      Issue.record("no way on")
      return
    }
    #expect(parts.map(\.name) == ["Calendar"])
    let request = ConnectionWords.request(flow.service, name: flow.name)
    #expect(request.contains("“Xinu Bot”") && request.contains("It reads my mail and calendar."))
    scene.outcome(.granted)
    await flow.connect(without: parts[0].id)
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    await scene.model.load()
    #expect(flow.row?.parts?.map(\.name) == ["Mail"])
  }

  /// Let the daemon save the sign-in, then report the same lost answer the transport gives
  /// after its retries. Only the clock of the flow decides when accounts can be read again.
  private func loseAnswer(_ scene: ConnectionsScene, comesBack: Bool) async -> HeldClock {
    let away = Mutex(false)
    await scene.demo.daemon.turn { daemon in
      let answer = daemon.beside
      daemon.beside = { method, path, body in
        if path == "/accounts", method == "GET", away.withLock({ $0 }) {
          throw TransportError.hostSilent
        }
        let result = try answer?(method, path, body)
        if path.hasSuffix("/oauth/finish") {
          away.withLock { $0 = true }
          throw NoWord()
        }
        return result
      }
    }
    return HeldClock {
      if comesBack { away.withLock { $0 = false } }
    }
  }

  // The limit counts the wait for the main actor too, which takes minutes while the whole suite begins at once.
  @Test(.timeLimit(.minutes(20))) func aLostAnswerIsAskedForAgain() async throws {
    let scene = try await ConnectionsScene()
    let clock = await loseAnswer(scene, comesBack: true)
    let flow = scene.flow(.service("notes"), clock: clock)
    await flow.connect(to: "personal")
    #expect(clock.waits == [.milliseconds(500)])
    #expect(scene.demo.connections.turn { $0.rows.first?.words } == .working)
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
  }

  /// It looks for twenty seconds, and then says that it cannot tell.
  @Test(.timeLimit(.minutes(20))) func anAnswerThatNeverComesIsNotCalledARefusal() async throws {
    let scene = try await ConnectionsScene()
    let clock = await loseAnswer(scene, comesBack: false)
    let flow = scene.flow(.service("notes"), clock: clock)
    await flow.connect(to: "personal")
    #expect(scene.demo.connections.turn { $0.rows.first?.words } == .working)
    #expect(flow.page == .trouble(.init(sentence: Words.notHeard, act: .tryAgain)))
    #expect(clock.waits == Array(repeating: .milliseconds(500), count: 40))
  }

  // MARK: Set-up

  @Test func aGuideGoesOnWhereItWasLeft() async throws {
    let scene = try await ConnectionsScene()
    scene.demo.connections.turn { $0.services[0] = DemoConnections.google(.once) }
    await scene.model.load()
    let first = scene.flow(.service("google"))
    await first.connect(to: "personal")
    #expect(first.page == .guide)
    #expect(first.row?.step?.n == 1)
    await first.check()
    #expect(first.row?.step?.n == 2)

    // On the other device the same step is open.
    let second = scene.flow(.detail, id: first.id)
    await second.repair()
    #expect(second.page == .guide)
    await second.check()
    #expect(second.row?.step?.n == 3)
    await second.check()
    #expect(second.missing == "Nothing was pasted yet.")
    // The last step looks by itself, and the sign-in follows without a tap.
    await second.enter(["client_id": "id", "client_secret": "secret"])
    #expect(second.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    let sent = await scene.asked("/secrets/connector.\(try #require(first.id))")
    #expect(sent.count == 2)
  }

  @Test func onlyTheRightFileIsTaken() {
    let file = #"{"installed":{"client_id":"a.example","client_secret":"s","project_id":"p"}}"#
    #expect(
      (try? ClientFile.read(Data(file.utf8)).get())
        == ["client_id": "a.example", "client_secret": "s"])
    let web = file.replacingOccurrences(of: "installed", with: "web")
    #expect(throws: ClientFile.Wrong.web) { try ClientFile.read(Data(web.utf8)).get() }
    for other in ["", "{}", "[1]", #"{"installed":{"client_id":""}}"#] {
      #expect(throws: ClientFile.Wrong.another) { try ClientFile.read(Data(other.utf8)).get() }
    }
    #expect(throws: ClientFile.Wrong.another) { try ClientFile.read(nil).get() }
  }

  @Test func aWrongKeyIsSaidAndTheRightOneConnects() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("lists"))
    await flow.connect(to: "personal")
    #expect(flow.page == .key)
    await flow.enter(["key": "bad"])
    #expect(
      flow.page
        == .trouble(.init(sentence: "Lists did not accept that key.", act: .enterKey)))
    await flow.enter(["key": "good-key"])
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
  }

  // MARK: What is there

  @Test func oneTapRepairsFromTheCard() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com") {
        ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .signIn)
      }
    ])
    let card = Samples().card(
      .signIn(SignInCard(accountId: "acc_1", reason: "expired", name: "Google")))
    let actions = scene.stage.catalog.actions(card, CardStatus())
    #expect(actions.map(\.id).sorted() == ["give_up", "sign_in"])
    let main = try #require(actions.first { $0.id == "sign_in" })
    await scene.stage.perform(main.effect, card: card)
    let route = try #require(scene.stage.surface)
    #expect(route.surface == "connections")
    #expect(route.parameters == ["account": "acc_1", "repair": "yes"])
    #expect(scene.stage.catalog.screen(route, scene.stage) != nil)

    let flow = scene.flow(.detail, id: "acc_1")
    await flow.repair()
    #expect(flow.page == .connected(account: "sam@example.com", item: "Lunch on Friday"))
    #expect(scene.demo.connections.turn { $0.pages } == 1)
  }

  /// The sign-in of a model has a sheet of its own, and this page is not offered for it.
  @Test func aCardWithoutAConnectionKeepsItsOwnWay() {
    let card = Samples().card(.signIn(SignInCard(accountId: "someone", reason: "expired")))
    let actions = Catalog(registrations).actions(card, CardStatus())
    #expect(actions.map(\.id) == ["sign_in", "give_up"])
  }

  // MARK: Offered in a talk

  /// The owner taps the card, then the space. Until that second tap nothing is asked of the daemon.
  @Test func anOfferedServiceIsConnectedForTheSpaceThatWasAsked() async throws {
    let scene = try await ConnectionsScene()
    let flow = ConnectionFlow(
      .service("google"), for: "work", model: scene.model, stage: scene.stage, ports: [0])
    #expect(flow.notThere == nil)
    #expect(flow.spaces == ["work", "personal"])
    #expect(await scene.asked("/accounts").isEmpty)
    await flow.connect(to: flow.spaces[0])
    #expect(flow.row?.space == "work")
    guard case .connected = flow.page else {
      Issue.record("the page is \(flow.page)")
      return
    }
  }

  @Test func withoutACardPersonalStandsFirst() async throws {
    let scene = try await ConnectionsScene()
    #expect(scene.flow(.service("google")).spaces == ["personal", "work"])
  }

  @Test func anOfferOfAServiceThatIsGoneSaysSo() async throws {
    let scene = try await ConnectionsScene()
    let flow = scene.flow(.service("not_there"))
    #expect(flow.notThere == Words.notOffered)
  }

  /// A phone that a notice has woken may have no way to the Mac yet. Its first reading fails, and the next one does not.
  @Test func anOfferWhoseListCameLateHasItsChoices() async throws {
    let scene = try await ConnectionsScene()
    let model = ConnectionsModel(host: scene.workspace)
    let flow = ConnectionFlow(
      .service("google"), for: "work", model: model, stage: scene.stage, ports: [0])
    #expect(flow.notThere == nil)
    await scene.demo.daemon.turn {
      $0.refusals["/accounts"] = ErrorBody(code: .conflict, message: "", retryable: false)
    }
    await model.load()
    #expect(flow.notThere != nil)
    #expect(flow.notThere == model.problem)

    await scene.demo.daemon.turn { $0.refusals["/accounts"] = nil }
    await model.load()
    #expect(flow.notThere == nil)
    #expect(flow.page == .service("google"))
    #expect(flow.service?.available == true)
    #expect(flow.spaces == ["work", "personal"])
  }

  /// The same with a sign-in that has run out: its notice wakes the phone, the first reading fails, and the repair comes
  /// with the line, once.
  @Test func aRepairOpenedWithoutALineBeginsWhenThereIsOne() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com") {
        ($0.words, $0.reason, $0.next) = (.needsYou, "expired", .signIn)
      }
    ])
    await scene.demo.daemon.turn {
      $0.unreachable = .noInternet
      $0.cut()
    }
    try await eventually("the link is gone") { !scene.workspace.link.isLive }
    let model = ConnectionsModel(host: scene.workspace)
    let flow = ConnectionFlow(
      .detail, id: "acc_1", model: model, stage: scene.stage, ports: [0])
    #expect(flow.notThere == nil)
    let first = Task { await flow.follow(repairs: true) }
    try await eventually("it says why") { flow.notThere != nil }
    #expect(flow.notThere == model.problem && flow.page == .detail)
    first.cancel()
    await first.value

    // The view follows anew when the line is back. Nobody taps anything, and the daemon says nothing by itself.
    await scene.demo.daemon.turn { $0.unreachable = nil }
    try await eventually("the link is back") { scene.workspace.link.isLive }
    let done = ConnectionFlow.Page.connected(account: "sam@example.com", item: "Lunch on Friday")
    let second = Task { await flow.follow(repairs: true) }
    try await eventually("it is repaired") { flow.page == done }
    second.cancel()
    await second.value
    #expect(flow.notThere == nil)

    // The line drops and comes back once more, and the owner is not sent to the service again.
    let third = Task { await flow.follow(repairs: true) }
    scene.demo.connections.turn { $0.rows[0].label = "Sam" }
    try await eventually("it follows") {
      await scene.demo.connections.say("acc_1")
      return flow.row?.label == "Sam"
    }
    third.cancel()
    await third.value
    #expect(flow.page == done)
    #expect(scene.demo.connections.turn { $0.pages } == 1)
  }

  @Test func aConnectionThatIsGoneIsSaid() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com")
    ])
    #expect(scene.flow(.detail, id: "acc_1").notThere == nil)
    #expect(scene.flow(.detail, id: "acc_gone").notThere == Words.notConnected)
  }

  @Test func pauseIsAtOnceAndResumeIsSigned() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com")
    ])
    let flow = scene.flow(.detail, id: "acc_1")
    await flow.pause()
    #expect(flow.row?.words == .paused)
    #expect(ConnectionWords.state(try #require(flow.row), flow).hasPrefix("Paused."))

    await flow.resume()
    #expect(flow.isDone)
    // Nothing is resumed before the owner has signed, on the sheet that only the app can show.
    await scene.model.load()
    #expect(flow.row?.words == .paused)
    #expect(scene.stage.signing == nil)
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    guard case .owner(let body)? = scene.stage.signing?.request, case .policy(let policy) = body
    else {
      Issue.record("something else is signed")
      return
    }
    let asked = try #require(scene.demo.connections.turn { $0.rules.pending.last })
    #expect(policy.pendingId == asked.pendingId && asked.says(policy.diffDigest))
    try await scene.workspace.submit(body, reason: "Confirm")
    await scene.model.load()
    #expect(flow.row?.words == .working)
  }

  /// Another connection signs in as the same program, so the service is not asked, and the owner reads it before the yes.
  @Test func anAccessThatStaysAtTheServiceIsNamedBeforeTheRemoval() async throws {
    var row = DemoConnections.connected("acc_1", "sam@example.com")
    row.stays = "The access is deleted here, but it still exists at Google."
    let scene = try await ConnectionsScene([row])
    let shown = try #require(scene.flow(.confirmRemoval(part: nil), id: "acc_1").row)
    #expect(
      Words.removal("Google", shown.label, stays: shown.stays)
        == "Your bots lose sam@example.com at once. The access is deleted here, but it still exists at Google. What they have read stays."
    )
  }

  @Test func aPartIsPausedAndRemovedByItself() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com")
    ])
    let flow = scene.flow(.detail, id: "acc_1")
    await flow.pause("acc_1_google-calendar")
    #expect(flow.row?.words == .working)
    #expect(flow.row?.parts?.map(\.paused) == [false, true])
    await flow.remove("acc_1_google-calendar")
    #expect(
      flow.page
        == .removed(
          .init(
            service: "Google", part: "Calendar", label: "sam@example.com",
            accounts: ["acc_1_google-calendar"])))
    #expect(
      Words.leftBehind("Google", "Calendar").hasPrefix(
        "\(Words.partRemoved("Google", "Calendar")) "))
    #expect(flow.row?.parts?.count == 1)
    await flow.remove(nil)
    #expect(
      flow.page
        == .removed(
          .init(
            service: "Google", part: nil, label: "sam@example.com",
            accounts: ["acc_1", "acc_1_gmail"])))
    #expect(scene.model.connected.first?.words == .removing)
    // The page says "Removed" only once the list does not show it any more.
    guard case .removed(let removed) = flow.page else { return }
    #expect(flow.isRemoving(removed))
    scene.demo.connections.turn { $0.rows.removeAll { $0.id == "acc_1" } }
    await scene.model.load()
    #expect(!flow.isRemoving(removed))
  }

  /// "Also delete what it read" names the account and each of its parts, and nothing goes without a signature.
  @Test func whatWasReadIsForgottenWithASignature() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com")
    ])
    let flow = scene.flow(.detail, id: "acc_1")
    await flow.remove(nil)
    guard case .removed(let removed) = flow.page else {
      Issue.record("nothing is offered")
      return
    }
    flow.forget(removed)
    #expect(flow.isDone)
    #expect(await scene.asked("/memory/purge").isEmpty)
    flow.closed()
    try await eventually("the sheet") { scene.stage.signing != nil }
    guard case .purge(let purge, let account)? = scene.stage.signing?.request else {
      Issue.record("something else is signed")
      return
    }
    let body = OwnerBody.purge(purge)
    let refs = ["from:acc_1", "from:acc_1_gmail", "from:acc_1_google-calendar"]
    #expect(purge.refs == refs)
    // The sheet says it in words, for an id tells the owner nothing.
    #expect(account == "sam@example.com")
    #expect(
      OwnerWords.title(body, of: account) == "Delete everything read from sam@example.com")
    #expect(OwnerWords.title(body) == "Delete everything read from one connection")
    #expect(OwnerWords.isForGood(body))
    #expect(!OwnerWords.fields(body).contains { $0.value.contains("acc_") })
    try await scene.workspace.submit(body, reason: OwnerWords.title(body))
    #expect(await scene.asked("/memory/purge").count == 1)

    // With anything else in it, it is a purge like any other: it says how much goes, and shows no id.
    let other = OwnerBody.purge(
      OwnerPurge(expiresAt: 0, epoch: 0, deviceId: "", nonce: "", refs: refs + ["msg:1"]))
    #expect(OwnerWords.title(other) == "Delete for good")
    #expect(
      OwnerWords.fields(other).map(\.value) == ["The 4 things you picked on the list before this"])
  }

  @Test func aTryThatNeverWorkedLeavesWithoutAQuestion() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.closed)
    let flow = scene.flow(.service("google"))
    await flow.connect(to: "personal")
    await flow.remove(nil)
    #expect(flow.isDone)
    #expect(scene.model.unfinished.isEmpty)
  }

  @Test func whatWasSignedAndNeverConnectedGoesWithOneButton() async throws {
    let scene = try await ConnectionsScene()
    let own = "house_maker.own_halden"
    scene.demo.connections.turn { state in
      state.services.append(
        ServiceView(
          id: own, name: "Halden (api.example.com)", aliases: [], group: "other",
          route: "built_in", setup: .none, available: true, signIn: .key, canRemove: true))
    }
    await scene.model.load()
    // One of ours has no such button, and nothing is sent for it.
    await scene.flow(.service("notes")).removeService()
    #expect(await scene.demo.daemon.seen.filter { $0.method == "DELETE" }.isEmpty)
    let flow = scene.flow(.service(own))
    await flow.removeService()
    #expect(await scene.asked("/accounts/\(own)").map(\.method) == ["DELETE"])
    #expect(flow.isDone)
    #expect(scene.model.service(own) == nil)
  }

  @Test func aSecondTryTakesThePlaceOfTheFirst() async throws {
    let scene = try await ConnectionsScene()
    scene.outcome(.closed)
    for space in ["personal", "personal", "work"] {
      await scene.flow(.service("google")).connect(to: space)
    }
    #expect(scene.model.unfinished.map(\.space) == ["personal", "work"])
  }

  @Test func whatCanBeAddedStandsUnderOneHeadingWithTheSuitesFirst() async throws {
    let scene = try await ConnectionsScene()
    #expect(
      scene.model.services.map(\.id)
        == [
          "google", "microsoft", "imap", "telegram", "apple_notes", "notes", "lists", "mcp.address",
        ])
  }

  // MARK: Search

  @Test(arguments: [
    ("goo", ["google"]), ("GMAIL", ["google"]), ("  outlook ", ["microsoft"]),
    // A closed one is there for whoever looks for it, by any of its names and without its accents.
    ("harbour", ["mcp.harbour_bank"]), ("tresor", ["mcp.harbour_bank"]),
    ("TRÉSOR", ["mcp.harbour_bank"]), ("no such thing", []),
  ]) func aServiceIsFoundByAnyOfItsNames(words: String, ids: [String]) async throws {
    let scene = try await ConnectionsScene()
    #expect(scene.model.found(words).map(\.id) == ids)
  }

  @Test func withoutWordsTheListIsAsItWas() async throws {
    let scene = try await ConnectionsScene()
    for words in ["", "   "] {
      #expect(scene.model.found(words).map(\.id) == scene.model.services.map(\.id))
    }
    #expect(!scene.model.services.contains { !$0.available })
    #expect(scene.model.byAddress?.id == "mcp.address")
  }

  @Test func aServiceThatIsAwaySaysSoAndLeavesNothing() async throws {
    let scene = try await ConnectionsScene()
    for reason in ["not_available", "issuer_changed"] {
      scene.demo.connections.turn { $0.guardReason = reason }
      let flow = scene.flow(.service("notes"))
      await flow.connect(to: "personal")
      let sentence = "Notes is not available right now. Nothing was changed."
      #expect(flow.page == .trouble(.init(sentence: sentence, act: nil)))
      #expect(scene.model.unfinished.isEmpty)
    }
  }

  @Test func whatWasLookedAtLongAgoIsSaidOverItsTools() async throws {
    let scene = try await ConnectionsScene(in: .scene("connections_old"))
    let flow = scene.flow(.detail, id: "acc_tasks")
    await flow.lookAtTools()
    #expect(flow.page == .tools)
    #expect(flow.row?.checkedLongAgo == true)
    #expect(Words.checkedLongAgo == "Checked a while ago. Please look at each tool.")
  }

  /// Also in the sheet that opens from a card, where nobody follows the page.
  @Test func theBotsStandWithTheirNames() async throws {
    let scene = try await ConnectionsScene(
      [DemoConnections.connected("acc_1", "sam@example.com")], in: .scene("connections"))
    let row = try #require(scene.model.row("acc_1"))
    #expect(row.bots.map { scene.model.bots[$0] } == ["Poppy", "Mara"])
  }

  /// What another device does is on this one without anybody asking for it.
  @Test func aChangeElsewhereIsSeen() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com")
    ])
    let following = Task { await scene.model.follow() }
    defer { following.cancel() }
    try await eventually("the bots") { !scene.model.bots.isEmpty || scene.model.answer != nil }
    scene.demo.connections.turn {
      ($0.rows[0].words, $0.rows[0].reason, $0.rows[0].next) = (.needsYou, "expired", .signIn)
    }
    try await eventually("the row") {
      await scene.demo.connections.say("acc_1")
      return scene.model.connected.first?.words == .needsYou
    }
  }

  @Test func onTheOtherDeviceTheChoiceIsNotOffered() async throws {
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "sam@example.com") {
        ($0.words, $0.next, $0.on) = (.notFinished, .choose, "Mac")
      }
    ])
    let flow = scene.flow(.detail, id: "acc_1")
    #expect(ConnectionWords.state(try #require(flow.row), flow) == "Choose on your Mac.")
  }

  @Test func anEndIsSaidThreeDaysAhead() async throws {
    let at = { (days: Double) in
      Int(Date().addingTimeInterval(days * 86_400).timeIntervalSince1970 * 1000)
    }
    let scene = try await ConnectionsScene([
      DemoConnections.connected("acc_1", "a@x.example") {
        $0.deadlines = [ConnectionDeadline(kind: .grant, at: at(2))]
      },
      DemoConnections.connected("acc_2", "b@x.example") {
        $0.deadlines = [ConnectionDeadline(kind: .grant, at: at(20))]
      },
    ])
    let states = try ["acc_1", "acc_2"].map { id in
      let flow = scene.flow(.detail, id: id)
      return ConnectionWords.state(try #require(flow.row), flow)
    }
    #expect(states[0].hasPrefix("Google will ask you to sign in again on "))
    #expect(states[1].hasPrefix("Mail and calendar work. Last looked "))
  }

  @Test func whatWorksIsNamed() {
    let part = { (name: String, words: String) in
      ConnectionPart(id: name, service: name, name: name, words: words, paused: false)
    }
    let (mail, calendar) = (part("Mail", "working"), part("Calendar", "working"))
    #expect(Words.works("Google", [mail, calendar]) == "Mail and calendar work.")
    #expect(Words.works("Google", [mail, part("Calendar", "paused")]) == "Mail works.")
    #expect(Words.works("Google", [part("Files", "working")]) == "Files work.")
    #expect(Words.works("Notes", nil) == "Notes works.")
  }

  @Test func aSentenceStaysTheSameForNamesThatShout() {
    #expect(ConnectionWords.small("SMS and calls") == "SMS and calls")
    #expect(ConnectionWords.small("Mail") == "mail")
    #expect(ConnectionWords.small("") == "")
  }
}
