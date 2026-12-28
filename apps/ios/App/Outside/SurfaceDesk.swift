import Foundation
import WidgetKit
import XinuCards
import XinuProtocol
import XinuShared
import XinuStore
import XinuSync

/// Writes what the widgets of the owner show, and only for those that are on the Home Screen. A widget that was taken away
/// loses its file the next time the app looks.
@MainActor
final class SurfaceDesk {
  private let client: Client
  private let folder: SharedFolder?
  /// The kinds of the widgets that the owner has. Nil: the system did not say, and then nothing changes.
  private let placed: @MainActor () async -> Set<String>?
  private let reload: @MainActor (String) -> Void
  private let now: @MainActor () -> Date
  private var following: Task<Void, Never>?

  init(
    client: Client, folder: SharedFolder?,
    placed: @escaping @MainActor () async -> Set<String>? = SurfaceDesk.onTheHomeScreen,
    reload: @escaping @MainActor (String) -> Void = SurfaceDesk.draw,
    now: @escaping @MainActor () -> Date = { Date() }
  ) {
    self.client = client
    self.folder = folder
    self.placed = placed
    self.reload = reload
    self.now = now
  }

  /// The controls are among them, wherever the owner has put them.
  static func onTheHomeScreen() async -> Set<String>? {
    guard let widgets = try? await WidgetCenter.shared.currentConfigurations(),
      let controls = try? await ControlCenter.shared.currentControls()
    else { return nil }
    return Set(widgets.map(\.kind) + controls.map(\.kind))
  }

  static func draw(_ kind: String) {
    if kind.hasPrefix("house.") {
      ControlCenter.shared.reloadControls(ofKind: kind)
    } else {
      WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }
  }

  /// The app is open: writes them now and at each change of the list, until `rest`.
  func follow() {
    following?.cancel()
    guard case .open(let workspace) = client.phase else { return }
    following = Task { [weak self] in
      for await _ in workspace.store.observeRoster() {
        await self?.write(from: workspace)
      }
    }
  }

  func rest() {
    following?.cancel()
    following = nil
  }

  /// Also when the app was only woken for a moment. A file that cannot be written now, as while the phone is locked,
  /// stays as it was and says of when it is.
  func write(from workspace: Workspace) async {
    guard let folder, let kinds = await placed() else { return }
    let wanted = Set(Surface.allCases.filter { !$0.kinds.isDisjoint(with: kinds) })
    for surface in folder.written.subtracting(wanted) { try? folder.remove(surface) }
    guard !wanted.isEmpty, let roster = await Self.first(workspace.store.observeRoster()),
      roster.isRead
    else { return }
    // Read first, and then written without a pause: an unpairing in between would leave a file behind.
    let trips = wanted.contains(.nextTrip) ? (try? await workspace.store.trips()) : nil
    let views = wanted.contains(.keptViews) ? (try? await workspace.store.keptViews()) : nil
    guard !Task.isCancelled, !workspace.isOver, isPaired else { return }
    if wanted.contains(.needsYou) { put(Self.needs(roster), for: .needsYou, in: folder) }
    if let trips {
      put(TripAhead(next: Self.next(of: trips, at: now())), for: .nextTrip, in: folder)
    }
    if let views { put(Self.shown(views, by: roster.bots), for: .keptViews, in: folder) }
  }

  /// The pairing can be on its way out before the workspace is closed.
  private var isPaired: Bool {
    switch client.phase {
    case .unpaired, .removing, .notRemoved: false
    default: true
    }
  }

  private static func first<Value: Sendable>(_ stream: AsyncStream<Value>) async -> Value? {
    for await value in stream { return value }
    return nil
  }

  private func put<Content: Codable & Sendable & Equatable>(
    _ content: Content, for surface: XinuShared.Surface, in folder: SharedFolder
  ) {
    let before = folder.read(Content.self, of: surface)
    let isSame = before?.content == content
    // The same again only makes it younger, and a widget can be drawn anew only so many times a day.
    if isSame, let before, now().timeIntervalSince(before.asOf) < Dated<Content>.fresh / 2 {
      return
    }
    guard (try? folder.write(Dated(content, asOf: now()), for: surface)) != nil else { return }
    for kind in surface.kinds { reload(kind) }
  }

  // MARK: The house

  /// Reads the house and writes it, when something that shows it is placed. It needs no open app: a widget is looked at
  /// just when the app is not.
  func writeHouse() async {
    guard await showsHouse(), let house = await client.houseOutside() else { return }
    write(house)
  }

  private func showsHouse() async -> Bool {
    guard folder != nil, let kinds = await placed() else { return false }
    return !XinuShared.Surface.house.kinds.isDisjoint(with: kinds)
  }

  /// The file as it is, for whoever may not open the store now.
  var shownHouse: ShownHouse? { folder?.read(ShownHouse.self, of: .house)?.content }

  /// What a tap out there has brought about, and which thing it was for. Without a new word of the house the old one keeps its time.
  func write(_ house: HouseView?, trouble: String?, of part: String? = nil) async {
    guard await showsHouse(), let folder else { return }
    let until = now().addingTimeInterval(Self.troubleShows)
    let said = trouble.map { ShownHouse.Trouble($0, until: until, part: part) }
    if let house { return write(house, said) }
    guard isPaired, let before = folder.read(ShownHouse.self, of: .house) else { return }
    let after = Dated(before.content.with(said), asOf: before.asOf)
    guard (try? folder.write(after, for: .house)) != nil else { return }
    for kind in XinuShared.Surface.house.kinds { reload(kind) }
  }

  private func write(_ house: HouseView, _ trouble: ShownHouse.Trouble? = nil) {
    guard let folder, isPaired else { return }
    put(ShownHouse(house, at: now(), trouble: trouble), for: .house, in: folder)
  }

  /// Long enough to read it.
  private static let troubleShows: TimeInterval = 60

  // MARK: What stands in them

  /// Each bot once, with the first thing that it waits for.
  static func needs(_ roster: RosterContent) -> NeedsYou {
    let threads = Dictionary(
      (roster.threads + roster.away).map { ($0.id, $0.thread.bot) }, uniquingKeysWith: { $1 })
    var entries: [NeedsYou.Entry] = []
    for card in roster.waiting {
      guard let slug = threads[card.threadId],
        let bot = roster.bots.first(where: { $0.slug == slug }),
        !entries.contains(where: { $0.bot.slug == slug })
      else { continue }
      entries.append(NeedsYou.Entry(bot: ShownBot(bot), kind: kind(card)))
    }
    return NeedsYou(entries: entries)
  }

  private static func kind(_ card: CardRecord) -> NeedsYou.Kind {
    switch card.body {
    case .approval: .approval
    case .question: .question
    case .draft: .draft
    default: .other
    }
  }

  /// The first part that is still ahead. One that was cancelled is none.
  static func next(of trips: [TripCard], at now: Date) -> NextTrip? {
    trips.flatMap(\.segments).filter { $0.status != .cancelled }.compactMap(NextTrip.init)
      .filter { !$0.isOver(at: now) }.min { $0.start < $1.start }
  }

  static func shown(_ views: [KeptView], by bots: [BotRecord]) -> ShownViews {
    ShownViews(
      views: views.filter { $0.removedAt == nil }.compactMap { view in
        bots.first { $0.slug == view.bot }.map {
          ShownViews.Entry(
            id: view.id, title: view.title, bot: ShownBot($0), thread: view.threadId,
            card: view.cardId)
        }
      })
  }
}

extension NextTrip {
  /// The daemon gives a time as `{ local, timeZone }`, and of a stay without an hour only its day.
  init?(_ part: TripSegment) {
    guard case .object(let fields) = part.start,
      case .string(let local)? = fields["local"] ?? fields["at"]
    else { return nil }
    let name: String? = if case .string(let zone)? = fields["timeZone"] { zone } else { nil }
    let there = name.flatMap(TimeZone.init(identifier:)) ?? .current
    let day = Date.ISO8601FormatStyle(timeZone: there).year().month().day()
    let minute = day.time(includingFractionalSeconds: false)
    let found: (start: Date, hasTime: Bool)
    if local.count >= 16, let date = try? Date(String(local.prefix(16)) + ":00", strategy: minute) {
      found = (date, true)
    } else if let date = try? Date(String(local.prefix(10)), strategy: day) {
      found = (date, false)
    } else {
      return nil
    }
    self.init(
      kind: part.kind.rawValue, start: found.start, zone: name, hasTime: found.hasTime,
      place: part.startPlace.isEmpty ? part.endPlace : part.startPlace)
  }
}
