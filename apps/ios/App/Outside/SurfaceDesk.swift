import Foundation
import Look
import WidgetKit
import XinuCards
import XinuProtocol
import XinuShared
import XinuStore
import XinuSync

/// Writes what the widgets of the owner show, and only for those that are on the Home Screen. A widget that was taken away
/// loses its file the next time the app looks. What nobody can vouch for now is not written, and what stands there of it
/// goes: an empty widget says less than a wrong one.
@MainActor
final class SurfaceDesk {
  private let client: Client
  private let folder: SharedFolder?
  /// The kinds of the widgets that the owner has. Nil: the system did not say, and then the files that are there are kept
  /// up to date and none is added.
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

  /// The app is open: writes them now and at each change of what they show, until `rest`.
  func follow() {
    following?.cancel()
    guard case .open(let workspace) = client.phase else { return }
    let store = workspace.store
    following = Task { [weak self] in
      await withTaskGroup(of: Void.self) { group in
        group.addTask { [weak self] in
          for await _ in store.observeRoster() { await self?.write(from: workspace) }
        }
        group.addTask { [weak self] in
          for await _ in store.observeTrips() { await self?.write(from: workspace) }
        }
        group.addTask { [weak self] in
          for await _ in store.observeKeptViews() { await self?.write(from: workspace) }
        }
      }
    }
  }

  func rest() {
    following?.cancel()
    following = nil
  }

  /// Also when the app was only woken for a moment. A file that cannot be written now, as while the phone is locked,
  /// stays as it was and says of when it is.
  func write(from workspace: Workspace, roster given: RosterContent? = nil) async {
    guard let folder else { return }
    let kinds = await placed()
    let wanted =
      kinds.map { all in Set(WidgetSurface.allCases.filter { !$0.kinds.isDisjoint(with: all) }) }
      ?? folder.written
    for surface in folder.written.subtracting(wanted) { erase(surface, in: folder) }
    if wanted.isDisjoint(with: [.needsYou, .keptViews]) { try? folder.keepOnly([]) }
    guard !wanted.isEmpty else { return }
    var found = given
    if found == nil { found = await Self.first(workspace.store.observeRoster()) }
    guard let roster = found else { return }
    // Read first, and then written without a pause: an unpairing in between would leave a file behind.
    let trips = wanted.contains(.nextTrip) ? (try? await workspace.store.trips()) : nil
    let views = wanted.contains(.keptViews) ? (try? await workspace.store.keptViews()) : nil
    let needs = wanted.contains(.needsYou) ? Self.needs(roster) : nil
    let shown = views.map { Self.shown($0, by: roster) }
    let waiting = needs?.entries.map(\.bot) ?? []
    let keeping = shown?.views.map(\.bot) ?? []
    let faces = roster.isRead ? Set((waiting + keeping).compactMap(\.face.smallest)) : []
    let pictures = await Self.read(faces.filter { !folder.holds($0) }, from: workspace)
    guard !Task.isCancelled, !workspace.isOver, isPaired else { return }
    // Before the Mac was read again nobody knows what of it still holds.
    guard roster.isRead else {
      for surface in wanted { erase(surface, in: folder) }
      try? folder.keepOnly([])
      return
    }
    // The pictures lie there before the file that names them.
    try? folder.keepOnly(faces)
    let new = pictures.filter { (try? folder.keep($1, as: $0)) != nil }
    func hasNew(_ bots: [ShownBot]) -> Bool {
      bots.contains { $0.face.smallest.map { new[$0] != nil } ?? false }
    }
    for surface in wanted {
      switch surface {
      case .needsYou: put(needs, for: surface, in: folder, hasNewPicture: hasNew(waiting))
      case .nextTrip:
        put(
          trips.map { TripAhead(next: Self.next(of: Self.known($0, by: roster), at: now())) },
          for: surface, in: folder)
      case .keptViews: put(shown, for: surface, in: folder, hasNewPicture: hasNew(keeping))
      // It comes by a way of its own (`writeHouse`).
      case .house: break
      }
    }
  }

  /// One that cannot be had now is tried again the next time. Until then the widget shows the drawn face.
  private static func read(
    _ digests: Set<Sha256>, from workspace: Workspace
  ) async -> [Sha256: Data] {
    var found: [Sha256: Data] = [:]
    for digest in digests { found[digest] = try? await workspace.botPicture(digest) }
    return found
  }

  /// The pairing can be on its way out before the workspace is closed.
  private var isPaired: Bool {
    switch client.phase {
    case .unpaired, .removing, .notRemoved: false
    default: true
    }
  }

  static func first<Value: Sendable>(_ stream: AsyncStream<Value>) async -> Value? {
    for await value in stream { return value }
    return nil
  }

  private func erase(_ surface: WidgetSurface, in folder: SharedFolder) {
    guard folder.written.contains(surface), (try? folder.remove(surface)) != nil else { return }
    for kind in surface.kinds { reload(kind) }
  }

  /// Nil: it could not be read.
  private func put<Content: Codable & Sendable & Equatable>(
    _ content: Content?, for surface: WidgetSurface, in folder: SharedFolder,
    hasNewPicture: Bool = false
  ) {
    guard let content else { return erase(surface, in: folder) }
    let before = folder.read(Content.self, of: surface)
    let isSame = before?.content == content
    // The same again only makes it younger, and a widget can be drawn anew only so many times a day.
    if isSame, !hasNewPicture, let before,
      now().timeIntervalSince(before.asOf) < Dated<Content>.fresh / 2
    {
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
    return !WidgetSurface.house.kinds.isDisjoint(with: kinds)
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
    for kind in WidgetSurface.house.kinds { reload(kind) }
  }

  private func write(_ house: HouseView, _ trouble: ShownHouse.Trouble? = nil) {
    guard let folder, isPaired else { return }
    put(ShownHouse(house, at: now(), trouble: trouble), for: .house, in: folder)
  }

  /// Long enough to read it.
  private static let troubleShows: TimeInterval = 60

  // MARK: What stands in them

  /// The bots that may be named outside the app.
  private static func bots(_ roster: RosterContent) -> [Slug: BotRecord] {
    let shown = roster.bots.filter {
      $0.state == .active && !roster.roster.hidden.contains($0.slug)
    }
    return Dictionary(shown.map { ($0.slug, $0) }, uniquingKeysWith: { $1 })
  }

  /// Each bot once, with the first thing that it waits for. One that is not named is there all the same, without a word
  /// of which it is: "Nothing needs you" would be wrong.
  static func needs(_ roster: RosterContent) -> NeedsYou {
    let bots = bots(roster)
    let threads = Dictionary(
      (roster.threads + roster.away).map { ($0.id, $0.thread) }, uniquingKeysWith: { $1 })
    var entries: [NeedsYou.Entry] = []
    var hasOthers = false
    for card in roster.waiting {
      guard let thread = threads[card.threadId], let bot = bots[thread.bot],
        bot.spaces.contains(thread.space)
      else {
        hasOthers = true
        continue
      }
      guard !entries.contains(where: { $0.bot.slug == bot.slug }) else { continue }
      entries.append(NeedsYou.Entry(bot: ShownBot(bot), kind: kind(card)))
    }
    return NeedsYou(entries: entries, hasOthers: hasOthers)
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

  /// The trips of talks that are open, of a bot that works in the space of the talk now.
  static func known(_ trips: [TripOfTalk], by roster: RosterContent) -> [TripCard] {
    let bots = bots(roster)
    let talks = Dictionary(
      roster.threads.map { ($0.id, $0.thread) }, uniquingKeysWith: { $1 })
    return trips.filter { one in
      guard one.state == .open || one.state == .resolved, let talk = talks[one.thread] else {
        return false
      }
      return bots[talk.bot]?.spaces.contains(talk.space) == true
    }.map(\.trip)
  }

  /// Only the views that the owner gave to the widgets, under the names that they have for them.
  static func shown(_ views: [KeptView], by roster: RosterContent) -> ShownViews {
    let bots = bots(roster)
    return ShownViews(
      views: views.compactMap { view in
        guard view.removedAt == nil, view.places.widget, let bot = bots[view.bot],
          bot.spaces.contains(view.space)
        else { return nil }
        return ShownViews.Entry(
          id: view.id, title: view.name, bot: ShownBot(bot), thread: view.threadId,
          card: view.cardId)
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
