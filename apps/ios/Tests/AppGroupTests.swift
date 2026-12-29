import Foundation
import SwiftUI
import Testing
import XinuPlatform
import XinuProtocol
import XinuRooms
import XinuSecurity
import XinuSigning

@testable import XinuDemo
@testable import XinuPhone
@testable import XinuShared
@testable import XinuStore
@testable import XinuSync

/// What lies in the app group: only what a widget shows that the owner has, and nothing after the pairing.
@MainActor @Suite struct AppGroupTests {
  private let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  private let start = Date(timeIntervalSince1970: 1_798_300_000)
  private var folder: SharedFolder { SharedFolder(root: root) }

  private func clean() { try? FileManager.default.removeItem(at: root) }

  /// Every file in it, by its path.
  private func files() -> [String] {
    let all = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
    return (all?.compactMap { $0 as? URL } ?? []).filter { !$0.hasDirectoryPath }
      .map(\.lastPathComponent).sorted()
  }

  private func opened() async throws -> (Demo, Workspace) {
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let demo = try await Demo(pace: .milliseconds(1))
    await demo.client.start()
    await demo.client.unlock()
    guard case .open(let workspace) = demo.client.phase else { throw Closed() }
    for await roster in workspace.store.observeRoster() where roster.isRead { break }
    return (demo, workspace)
  }

  private struct Closed: Error {}

  @MainActor private final class Home {
    var kinds: Set<String>? = []
    var drawn: [String] = []
  }

  private func desk(_ demo: Demo, _ home: Home) -> SurfaceDesk {
    SurfaceDesk(
      client: demo.client, folder: folder, placed: { home.kinds },
      reload: { home.drawn.append($0) }, now: { [start] in start })
  }

  // MARK: Rule 44

  @Test func aFileIsThereOnlyWhileItsWidgetIs() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    let desk = desk(demo, home)

    await desk.write(from: workspace)
    #expect(files().isEmpty, "nothing before the first widget is placed")

    home.kinds = ["needs.you"]
    await desk.write(from: workspace)
    #expect(files() == ["needs-you.json"])
    #expect(home.drawn == ["needs.you"])

    home.kinds = nil
    await desk.write(from: workspace)
    #expect(files() == ["needs-you.json"], "the system did not say, so nothing changes")

    home.kinds = ["trip.next"]
    await desk.write(from: workspace)
    #expect(files() == ["next-trip.json"])

    home.kinds = []
    await desk.write(from: workspace)
    #expect(files().isEmpty, "nothing after the last one was taken away")
  }

  /// What this device knew before it read its Mac again may have been taken back there.
  @Test func beforeTheMacWasReadNothingStays() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    home.kinds = ["needs.you", "view.small"]
    let desk = desk(demo, home)
    await desk.write(from: workspace)
    #expect(files().contains("needs-you.json"))
    let locked = try await Demo(.unpaired, pace: .milliseconds(1))
    await SurfaceDesk(
      client: locked.client, folder: folder, placed: { home.kinds }, reload: { _ in }
    ).write(from: workspace)
    #expect(files().contains("needs-you.json"), "one that is not paired writes and erases nothing")

    try await workspace.store.askForSnapshot()
    await desk.write(from: workspace)
    #expect(files().isEmpty)
  }

  @Test func theSameAgainDrawsNothingAnew() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    home.kinds = ["needs.you"]
    let desk = desk(demo, home)
    await desk.write(from: workspace)
    await desk.write(from: workspace)
    #expect(home.drawn == ["needs.you"])
  }

  /// The small copy lies beside the file while a widget shows its bot, and goes with the widget, with another picture
  /// and with the pairing.
  @Test func thePictureOfABotIsThereOnlyWhileAWidgetShowsIt() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    home.kinds = ["needs.you"]
    let desk = desk(demo, home)
    let pictures = (0..<2).map { Data("picture \($0)".utf8) }
    let digests = pictures.map(sha256Hex)
    let large = sha256Hex("the large one")
    var roster = try #require(await SurfaceDesk.first(workspace.store.observeRoster()))
    let slug = try #require(SurfaceDesk.needs(roster).entries.first?.bot.slug)
    let place = try #require(roster.bots.firstIndex { $0.slug == slug })
    func write(small: Sha256, gone: Bool? = nil) async {
      roster.bots[place].look = BotLook(
        shape: "egg", colour: "teal", picture: large, small: small, gone: gone)
      await desk.write(from: workspace, roster: roster)
    }

    // The bytes are not there yet: the widget shows the drawn face, and is drawn anew once they are.
    await write(small: digests[0])
    #expect(files() == ["needs-you.json"] && home.drawn.count == 1)
    for (bytes, digest) in zip(pictures, digests) {
      try workspace.store.keepOwnFile(bytes, as: digest)
    }
    await write(small: digests[0])
    #expect(files() == ["\(digests[0]).jpg", "needs-you.json"].sorted())
    #expect(folder.picture(digests[0]) == pictures[0] && home.drawn.count == 2)
    let shown = folder.read(NeedsYou.self, of: .needsYou)?.content.entries.first {
      $0.bot.slug == slug
    }
    #expect(shown?.bot.face.smallest == digests[0])
    await write(small: digests[0])
    #expect(home.drawn.count == 2)

    await write(small: digests[1])
    #expect(folder.picture(digests[0]) == nil && folder.picture(digests[1]) == pictures[1])
    await write(small: digests[1], gone: true)
    #expect(files() == ["needs-you.json"])
    await write(small: digests[1])
    home.kinds = ["trip.next"]
    await write(small: digests[1])
    #expect(files() == ["next-trip.json"])

    try folder.keep(pictures[0], as: digests[0])
    try folder.keep(pictures[0], as: "../../elsewhere")
    #expect(files() == ["\(digests[0]).jpg", "next-trip.json"].sorted())
    try folder.clear()
    #expect(files().isEmpty)
  }

  // MARK: The house

  /// It is there with its first widget or control, and says nothing of a door: it can be read on a locked phone.
  @Test func theFileOfTheHouseSaysNothingOfADoor() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    let desk = desk(demo, home)
    let house = SampleHouse.arranged()
    await desk.write(house.view, trouble: nil)
    #expect(files().isEmpty, "nothing before there is something to show it")
    home.kinds = ["house.part"]
    await desk.write(house.view, trouble: nil)
    #expect(files() == ["house.json"])
    let shown = try #require(desk.shownHouse)
    let door = try #require(shown.parts.first { $0.name == "Front door" })
    #expect(door.line == "Look in Rooms" && door.act == .locks && door.state == .off)
    let bytes = try Data(contentsOf: root.appending(path: "house.json"))
    #expect(!String(decoding: bytes, as: UTF8.self).localizedCaseInsensitiveContains("locked"))
    #expect(shown.parts.first { $0.name == "Big lamp" }?.isOn == true)
    #expect(shown.scenes.map(\.name) == ["Evening", "Good night"])
    #expect(home.drawn.contains("house.part") && home.drawn.contains("rooms.small"))

    // A tap that found no way says so beside what was known, which gets no younger by it.
    await desk.write(nil, trouble: "No way to the server.")
    #expect(desk.shownHouse?.said(at: start)?.words == "No way to the server.")
    #expect(desk.shownHouse?.said(at: start.addingTimeInterval(61)) == nil)
    #expect(desk.shownHouse?.parts == shown.parts)
    // On a control it stands only when it is about the thing of that control.
    let lamp = try #require(shown.parts.first { $0.name == "Big lamp" })
    await desk.write(nil, trouble: "Big lamp did not answer.", of: lamp.id)
    #expect(desk.shownHouse?.said(of: lamp.id, at: start)?.words == "Big lamp did not answer.")
    #expect(desk.shownHouse?.said(of: door.id, at: start) == nil)
    #expect(desk.shownHouse?.said(at: start)?.words == "Big lamp did not answer.")
    home.kinds = []
    await desk.write(from: workspace)
    #expect(files().isEmpty)
  }

  @Test func theHouseIsOldAfterAQuarterOfAnHour() {
    let house = Dated(ShownHouse(parts: [], scenes: []), asOf: start)
    #expect(!house.isOld(at: start.addingTimeInterval(14 * 60)))
    #expect(house.isOld(at: start.addingTimeInterval(16 * 60)))
  }

  // MARK: Rule 47

  @Test func theFileOfNeedsYouHasOnlyNamesAndKinds() throws {
    let bot = ShownBot(slug: "atlas", name: "Atlas", look: nil)
    let needs = NeedsYou(entries: [.init(bot: bot, kind: .approval)])
    let bytes = try JSONEncoder().encode(Dated(needs, asOf: start))
    let all = try JSONDecoder().decode(JSONValue.self, from: bytes)
    #expect(
      Self.names(all) == [
        "asOf", "bot", "content", "entries", "hasOthers", "kind", "name", "slug",
      ])
  }

  // MARK: What was taken back

  /// Two bots, of which `changed` makes what the owner did since then.
  private func roster(_ changed: (inout RosterContent) -> Void = { _ in }) -> RosterContent {
    var roster = RosterContent()
    roster.isRead = true
    roster.bots = [
      BotRecord(
        slug: "poppy", name: "Poppy", state: .active, primary: true, spaces: ["personal", "work"]),
      BotRecord(slug: "atlas", name: "Atlas", state: .active, primary: false, spaces: ["work"]),
    ]
    roster.threads = [("thr_1", "poppy", "personal"), ("thr_2", "atlas", "work")].map {
      ThreadSummary(
        thread: ThreadRecord(
          id: $0.0, bot: $0.1, space: $0.2, title: "A title", sessionNo: 1,
          labels: Labels(spaces: [], private: false, untrusted: false, privateSources: []),
          createdAt: 1),
        last: nil, run: nil, unread: false, waiting: 0)
    }
    changed(&roster)
    return roster
  }

  private func view(
    _ name: String, bot: Slug = "poppy", space: Slug = "personal", widget: Bool = true,
    removedAt: Millis? = nil
  ) -> KeptView {
    KeptView(
      id: "vw_\(name)", bot: bot, space: space, threadId: "thr_1", cardId: "crd_1", name: name,
      title: "Its first title", rev: 1, keptAt: 1, changedAt: 1,
      places: ViewPlaces(pin: true, home: true, widget: widget), removedAt: removedAt)
  }

  @Test func onlyViewsThatTheOwnerGaveToTheWidgetsAreThere() {
    let views = [
      view("Dinners"), view("Elsewhere", widget: false), view("Gone", removedAt: 2),
      view("Trains", bot: "atlas", space: "work"), view("Moved", bot: "atlas"),
      view("Nobody's", bot: "scout"),
    ]
    let shown = SurfaceDesk.shown(views, by: roster()).views
    #expect(shown.map(\.title) == ["Dinners", "Trains"], "each by the name that it has now")
    let archived = roster { $0.bots[1].state = .archived }
    #expect(SurfaceDesk.shown(views, by: archived).views.map(\.title) == ["Dinners"])
    let hidden = roster { $0.roster.hidden = ["poppy"] }
    #expect(SurfaceDesk.shown(views, by: hidden).views.map(\.title) == ["Trains"])
    let moved = roster { $0.bots[0].spaces = ["work"] }
    #expect(SurfaceDesk.shown(views, by: moved).views.map(\.title) == ["Trains"])
  }

  @Test func aTripIsOnlyThereFromATalkThatItsBotStillHas() {
    let trip = TripCard(
      trip: "spring", segments: [part("next", local: "2027-01-02T21:40")], gaps: [])
    func known(_ thread: ThreadId, _ state: CardState, _ roster: RosterContent) -> Int {
      SurfaceDesk.known([TripOfTalk(trip: trip, thread: thread, state: state)], by: roster).count
    }
    #expect(known("thr_1", .open, roster()) == 1)
    #expect(known("thr_1", .superseded, roster()) == 0)
    #expect(known("thr_3", .open, roster()) == 0, "its talk is gone")
    #expect(known("thr_1", .open, roster { $0.roster.hidden = ["poppy"] }) == 0)
    #expect(known("thr_2", .open, roster { $0.bots[1].state = .archived }) == 0)
    #expect(known("thr_1", .open, roster { $0.bots[0].spaces = ["work"] }) == 0)
  }

  /// "Nothing needs you" would be wrong, and the name of the hidden bot too much.
  @Test func aHiddenBotWaitsWithoutItsName() {
    let card = CardRecord(
      id: "crd_1", threadId: "thr_2", state: .open, createdBy: .engine,
      body: .notice(NoticeCard(code: "sample", text: "Private words", actions: [.ack])))
    let open = SurfaceDesk.needs(roster { $0.waiting = [card] })
    #expect(open.entries.map(\.bot.slug) == ["atlas"] && !open.hasOthers)
    let hidden = SurfaceDesk.needs(
      roster {
        $0.waiting = [card]
        $0.roster.hidden = ["atlas"]
      })
    #expect(hidden == NeedsYou(entries: [], hasOthers: true))
    #expect(SurfaceDesk.needs(roster()) == NeedsYou(entries: []))
  }

  @Test func aBotThatLostTheSpaceWaitsWithoutItsName() {
    var current = roster()
    current.waiting = [
      CardRecord(
        id: "crd_1", threadId: "thr_1", state: .open, createdBy: .engine,
        body: .notice(NoticeCard(code: "sample", text: "Private words", actions: [.ack])))
    ]
    #expect(SurfaceDesk.needs(current).entries.map(\.bot.slug) == ["poppy"])
    current.bots[0].spaces = ["work"]
    #expect(SurfaceDesk.needs(current) == NeedsYou(entries: [], hasOthers: true))
  }

  private static func names(_ value: JSONValue) -> Set<String> {
    switch value {
    case .object(let fields): fields.values.reduce(Set(fields.keys)) { $0.union(names($1)) }
    case .array(let items): items.reduce([]) { $0.union(names($1)) }
    default: []
    }
  }

  @Test func theNextPartOfATripIsTheFirstThatIsAheadAndGoesOn() throws {
    let trip = TripCard(
      trip: "spring",
      segments: [
        part("over", local: "2026-12-01T09:00"),
        part("cancelled", local: "2026-12-28T09:00", status: .cancelled),
        part("later", local: "2027-01-09T09:00"),
        part("next", local: "2027-01-02T21:40"),
      ], gaps: [])
    let next = try #require(SurfaceDesk.next(of: [trip], at: start))
    #expect(next.place == "next")
    // By the clock at that place: 21:40 in Tokyo is 12:40 UTC.
    #expect(next.start == (try Date("2027-01-02T12:40:00Z", strategy: .iso8601)))
    #expect(next.zone == "Asia/Tokyo")
    #expect(next.hasTime)
    #expect(SurfaceDesk.next(of: [], at: start) == nil)
  }

  @Test(arguments: [true, false])
  func theWidgetReadsWhatTheAppWrote(_ hasTrip: Bool) throws {
    defer { clean() }
    try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    let next = hasTrip ? NextTrip(part("next", local: "2027-01-02T21:40")) : nil
    let written = Dated(TripAhead(next: next), asOf: start)
    try folder.write(written, for: .nextTrip)
    #expect(folder.read(TripAhead.self, of: .nextTrip) == written)
  }

  @Test func ofAStayWithoutAnHourTheWholeDayCounts() throws {
    let stay = try #require(NextTrip(part("inn", local: "2027-01-02")))
    #expect(!stay.hasTime)
    #expect(!stay.isOver(at: try Date("2027-01-02T10:00:00Z", strategy: .iso8601)))
    #expect(stay.isOver(at: try Date("2027-01-02T15:00:01Z", strategy: .iso8601)))
    #expect(NextTrip(part("nowhere", local: "soon")) == nil)
  }

  private func part(
    _ place: String, local: String, status: TripSegment.Status = .booked
  ) -> TripSegment {
    TripSegment(
      recordId: "rec_1", kind: .flight, provider: "", reference: "", service: "",
      start: .object(["local": .string(local), "timeZone": .string("Asia/Tokyo")]), end: .null,
      startPlace: place, endPlace: "", status: status)
  }

  @Test func afterSixHoursItSaysOfWhenItIs() {
    let dated = Dated(NeedsYou(entries: []), asOf: start)
    #expect(!dated.isOld(at: start.addingTimeInterval(6 * 60 * 60)))
    #expect(dated.isOld(at: start.addingTimeInterval(6 * 60 * 60 + 1)))
  }

  // MARK: Rule 53

  @Test func theEndOfThePairingLeavesNothingInIt() async throws {
    defer { clean() }
    let (demo, workspace) = try await opened()
    let home = Home()
    home.kinds = Set(WidgetSurface.allCases.flatMap(\.kinds))
    let desk = desk(demo, home)
    await desk.write(from: workspace)
    #expect(files().contains("needs-you.json"))
    let key = SoftwareVault().makePushKey(KeyRef(for: "a pairing"))
    let writer = try folder.outbox.begin(to: key.publicKey, on: "dev_1")
    try writer.finish(comment: "one", at: start)

    try PhoneVault(folder: root.appending(path: "Store"), shared: folder).destroy()
    #expect(files().isEmpty)
  }
}

/// What anybody can read who has the locked phone in the hand.
@MainActor @Suite struct LockedSurfaceTests {
  /// The state that the daemon puts into a push. `daemon/test/push/activities.test.ts` holds what it sends against this
  /// same file.
  private func sent() throws -> Data {
    try Data(
      contentsOf: URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "Forms/activity-state.json"))
  }

  @Test func theStateThatThePushBringsIsReadAndHasNoWords() throws {
    let state = try JSONDecoder().decode(TaskActivityAttributes.ContentState.self, from: sent())
    #expect(state.state == RunState.needsOwner.rawValue)
    #expect(state.stepsDone == 3)
    #expect(state.stepsTotal == nil)
    #expect(state.asOf == Date(timeIntervalSinceReferenceDate: 820_000_000))
  }

  /// What the phone itself gives to the system beside it: where a tap leads, and no title.
  @Test func whatIsFollowedHasNoTitle() throws {
    let run = TaskActivityAttributes(runId: "run_1", threadId: "thr_1")
    let all = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(run))
    #expect(all == .object(["runId": .string("run_1"), "threadId": .string("thr_1")]))
  }

  /// A tap can start the app, and is heard once the app listens. Each is heard once.
  @Test func aCallThatIsTakenOverOutsideReachesTheApp() {
    let taken = TakenCall()
    var heard: [String] = []
    taken.take("act_1")
    taken.listen { heard.append($0) }
    #expect(heard == ["act_1"])
    taken.take("act_2")
    #expect(heard == ["act_1", "act_2"])
  }

  /// The lock screen says how a call stands, and offers to take it over only while somebody is there.
  @Test func aCallHasItsOwnWords() {
    let words = RunState.known.map { name in
      let state = TaskActivityAttributes.ContentState(
        state: name.rawValue, stepsDone: 0, asOf: .now)
      return (state.goesOn, String(localized: state.callWords))
    }
    #expect(words.count(where: \.0) == 3)
    #expect(words.allSatisfy { $0.0 == ($0.1 != "The call is over") })
  }

  /// A Mac with a newer version may name a state that this app does not know.
  @Test(arguments: RunState.known.map(\.rawValue) + ["something_new"])
  func eachStateHasWordsAndASymbol(_ name: String) {
    let state = TaskActivityAttributes.ContentState(state: name, stepsDone: 0, asOf: .now)
    #expect(!String(localized: state.words).isEmpty)
    #expect(!state.symbol.isEmpty)
  }

  /// The pixels of a widget as the system asks for it.
  private func drawn(_ view: some View, isLocked: Bool) throws -> Data {
    let renderer = ImageRenderer(
      content: view.frame(width: 158, height: 158).redacted(reason: isLocked ? .privacy : []))
    let image = try #require(renderer.cgImage)
    // Drawn once more into memory of our own: the picture does not always hand out its bytes.
    let space = CGColorSpaceCreateDeviceRGB()
    let context = try #require(
      CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return Data(bytes: try #require(context.data), count: context.bytesPerRow * context.height)
  }

  /// While the phone is locked every widget is the same picture, whatever is in it, also when the system still has its
  /// content.
  @Test func aLockedWidgetIsTheSameWhateverIsInIt() throws {
    let now = Date(timeIntervalSince1970: 1_798_300_000)
    let empty = WidgetFace(Dated<NeedsYou>?.none, now: now) { NeedsYouFace($0) }
    let locked = try drawn(empty, isLocked: true)

    let needs = WidgetFace(Dated(NeedsYou.example, asOf: now), now: now) { NeedsYouFace($0) }
    let trip = WidgetFace(Dated(TripAhead.example(at: now), asOf: now), now: now) {
      NextTripFace($0, now: now)
    }
    let view = WidgetFace(Dated(ShownViews.example, asOf: now), now: now) {
      KeptViewFace($0, isWide: false)
    }
    #expect(try drawn(needs, isLocked: true) == locked)
    #expect(try drawn(trip, isLocked: true) == locked)
    #expect(try drawn(view, isLocked: true) == locked)
    let open = try [
      drawn(needs, isLocked: false), drawn(trip, isLocked: false), drawn(view, isLocked: false),
    ]
    #expect(Set(open + [locked]).count == 4, "and open each shows its own")
  }
}
