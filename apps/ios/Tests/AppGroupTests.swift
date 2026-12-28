import Foundation
import Testing
import XinuPlatform
import XinuProtocol
import XinuRooms
import XinuSecurity
import XinuStore

@testable import XinuDemo
@testable import XinuPhone
@testable import XinuShared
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
    #expect(Self.names(all) == ["asOf", "bot", "content", "entries", "kind", "name", "slug"])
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
    home.kinds = Set(Surface.allCases.flatMap(\.kinds))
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

/// A run on the lock screen, where anybody can read it.
@Suite struct LockedSurfaceTests {
  /// Exactly what `daemon/src/gateway/push/activities.ts` sends.
  @Test func theStateThatThePushBringsIsReadAndHasNoWords() throws {
    let sent = Data(#"{"state":"needs_owner","stepsDone":3,"asOf":820000000}"#.utf8)
    let state = try JSONDecoder().decode(TaskActivityAttributes.ContentState.self, from: sent)
    #expect(state.state == RunState.needsOwner.rawValue)
    #expect(state.stepsDone == 3)
    #expect(state.stepsTotal == nil)
    #expect(state.asOf == Date(timeIntervalSinceReferenceDate: 820_000_000))
  }

  /// A Mac with a newer version may name a state that this app does not know.
  @Test(arguments: RunState.known.map(\.rawValue) + ["something_new"])
  func eachStateHasWordsAndASymbol(_ name: String) {
    let state = TaskActivityAttributes.ContentState(state: name, stepsDone: 0, asOf: .now)
    #expect(!String(localized: state.words).isEmpty)
    #expect(!state.symbol.isEmpty)
  }
}
