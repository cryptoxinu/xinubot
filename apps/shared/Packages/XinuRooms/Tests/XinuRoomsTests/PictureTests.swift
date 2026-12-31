import Look
import SwiftUI
import Testing
import XinuCompat
import XinuPlatform
import XinuProtocol
import XinuSync

@testable import XinuRooms

/// Every state of the drawings, beside its picture in `Pictures`: light and dark, and on the phone with the largest
/// letters too.
@MainActor @Suite struct PictureTests {
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]
  private static let page: CGFloat = Size.target == Size.touch ? 393 : 1000

  private func expectAlike(_ problems: [String]) {
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func check(
    _ view: some View, _ name: String, _ size: DynamicTypeSize = .large, width: CGFloat = Self.page,
    hasMenu: Bool = false
  ) {
    let largest = size == .large ? "" : "-largest"
    expectAlike(LookPicture.check(view, name + largest, width: width, size: size, hasMenu: hasMenu))
  }

  /// A house that has been read once and is followed by nobody.
  private func model(
    _ house: SampleHouse, _ change: (StandInHouse, RoomsModel) -> Void = { _, _ in }
  ) -> RoomsModel {
    let host = StandInHouse(house.view)
    let model = RoomsModel(
      host: host, clock: HeldClock(), calendar: greenwich, now: { SampleHouse.now })
    model.show(house.view)
    change(host, model)
    return model
  }

  private func list(_ model: RoomsModel) -> some View {
    RoomsList(model: model).padding(.bottom, Space.xl)
  }

  // MARK: Whether this phone tells

  private func desk(
    _ permission: HomePermission, _ book: HomeBook, here: Here? = nil
  ) -> HomeDesk {
    let watch = HomeWatch(
      region: TestRegion(permission, answers: permission, here: here),
      records: MemoryHomeRecords(book))
    let desk = HomeDesk(watch, now: { SampleHouse.now }, send: { _ in })
    desk.look()
    return desk
  }

  @Test(
    .enabled(if: Size.target == Size.touch, "only a phone goes along; runs on GitHub's Mac"),
    arguments: Self.sizes)
  func whenIAmHome(size: DynamicTypeSize) async {
    let place = HomePlace(lat: 1, lon: 2)
    let home = HomeBook.Said(.home, at: SampleHouse.now)
    let lost = desk(.always, HomeBook())
    await lost.turnOn()
    let pages = [
      desk(.unasked, HomeBook()), lost,
      desk(.always, HomeBook(place: place, now: home, told: home)),
      desk(.whileOpen, HomeBook(place: place, now: home, told: home)),
      desk(.refused, HomeBook()),
    ]
    let all = VStack(alignment: .leading, spacing: Space.l) {
      ForEach(Array(pages.enumerated()), id: \.offset) { _, desk in RoomsHome(desk: desk).content }
    }
    check(all.padding(.bottom, Space.xl), "rooms-home", size)
  }

  // MARK: The page

  @Test(arguments: Self.sizes) func theHouseOfTheDrawings(size: DynamicTypeSize) {
    check(list(model(.design())), "rooms", size)
  }

  @Test func aSmallHouse() { check(list(model(.small())), "rooms-3") }

  @Test func aLargeHouse() { check(list(model(.large())), "rooms-60") }

  /// The narrowest window beside the bots: fewer tiles, and none narrower.
  @Test(.enabled(if: Size.target != Size.touch, "a phone has no window; runs on GitHub's Mac"))
  func aNarrowWindow() {
    check(list(model(.design())), "rooms-narrow", width: 620)
  }

  /// Under its tile, and inside the page also at its right edge and its foot.
  @Test(
    .enabled(if: Size.target != Size.touch, "a phone opens a sheet; runs on GitHub's Mac"),
    arguments: ["Big lamp", "Shelf strip", "Heating", "Front door"])
  func aThingUnderItsTile(name: String) {
    let model = model(.design()) { _, model in model.opened = SampleHouse.design().id(name) }
    check(
      list(model).padding(.bottom, Space.xxl).opensUnderTile(model),
      "rooms-held-\(name.lowercased().replacing(" ", with: "-"))")
  }

  @Test func aLampOnItsWay() {
    let model = model(.design()) { _, model in
      let id = SampleHouse.design().id("Bedside lamp")
      model.tap(id)
    }
    check(list(model), "rooms-waiting")
  }

  @Test func aLockThatNobodyKnowsAbout() {
    var house = SampleHouse.design()
    house.change("Front door") { ($0.reach, $0.since) = (.unconfirmed, SampleHouse.evening) }
    check(list(model(house)), "rooms-not-known")
  }

  @Test func theServerAwayFromHome() {
    var house = SampleHouse.design()
    house.change { view in
      view.place = .away
      for index in view.parts.indices where view.parts[index].name != "Heating" {
        view.parts[index].reach = .away
      }
    }
    check(list(model(house)), "rooms-away")
  }

  @Test func noWayToTheServer() {
    let model = model(.design()) { host, model in
      host.link = .noInternet
      model.grewOld()
      model.tap(SampleHouse.design().id("Big lamp"))
    }
    check(list(model), "rooms-old")
  }

  @Test func noDevicesYet() {
    var house = SampleHouse()
    house.change { $0.line = "No devices yet. Put one in pairing mode, or tell me what you have." }
    check(list(model(house)), "rooms-none")
  }

  /// The question at the first search, on the page after a change, and the quiet way after a no (R-464, R-628).
  @Test(arguments: Self.sizes) func whetherThisIsHome(size: DynamicTypeSize) {
    func house(_ asks: HouseNetwork.Asks, _ passing: Bool? = nil) -> SampleHouse {
      var house = asks == .first ? SampleHouse() : SampleHouse.small()
      house.change { view in
        view.place = asks == .first ? .unknown("unknown") : .away
        for index in view.parts.indices { view.parts[index].reach = .away }
        view.network = HouseNetwork(
          mark: "m", link: .wifi, since: SampleHouse.evening - 3 * 86_400_000, asks: asks,
          passing: passing)
      }
      return house
    }
    for (asked, name) in [(house(.first), "home-first"), (house(.first, true), "home-passing")] {
      let rooms = model(asked)
      check(step(rooms, AddingModel(rooms: rooms)), name, size, width: 393)
    }
    check(list(model(house(.changed))), "home-changed", size)
    check(list(model(house(.no))), "home-no", size)
  }

  @Test(arguments: Self.sizes) func theStripOnHome(size: DynamicTypeSize) {
    check(
      RoomsStrip(model: model(.design())) {}.padding(.vertical, Space.l), "strip", size, width: 393)
  }

  // MARK: A thing, held

  @Test(arguments: Self.sizes) func aThingHeld(size: DynamicTypeSize) {
    let house = SampleHouse.design()
    let model = model(house)
    let names = ["Shelf strip", "Heating", "Front door", "Coffee machine", "Desk lamp"]
    let sheets = VStack(spacing: Space.xxl) {
      ForEach(names, id: \.self) { name in
        PartView(model: model, part: model.part(house.id(name))!)
        Hairline()
      }
    }
    check(sheets.padding(Space.page), "held", size, width: 393, hasMenu: true)
  }

  @Test func aLockThatCanBeLocked() {
    var house = SampleHouse.design()
    house.change("Front door") { $0.state[0].value = .string("unlocked") }
    let model = model(house)
    check(
      PartView(model: model, part: model.part(house.id("Front door"))!).padding(Space.page),
      "held-unlocked", width: 393)
  }

  /// What a program of a bot reaches says that this way is slower, and has no button that opens.
  @Test(arguments: Self.sizes) func whatABotsProgramReaches(size: DynamicTypeSize) {
    var house = SampleHouse.design()
    house.change("Big lamp") { ($0.built, $0.ofAccount) = (true, true) }
    let model = model(house)
    check(
      PartView(model: model, part: model.part(house.id("Big lamp"))!).padding(Space.page),
      "held-slower", size, width: 393)
  }

  /// What the owner may open, with each of the three answers to what bots may do.
  @Test(arguments: Self.sizes) func whatOnlyTheOwnerOpens(size: DynamicTypeSize) {
    var house = SampleHouse.design()
    house.change("Garage door") {
      $0.limits.tellsOnly = nil
      $0.choice = .always
    }
    house.change("Coffee machine") {
      $0.class = .guarded
      $0.choice = .never
    }
    let model = model(house)
    let sheets = VStack(spacing: Space.xxl) {
      ForEach(["Garage door", "Coffee machine"], id: \.self) { name in
        PartView(model: model, part: model.part(house.id(name))!)
        Hairline()
      }
    }
    check(sheets.padding(Space.page), "held-guarded", size, width: 393, hasMenu: true)
  }

  @Test(arguments: Self.sizes) func speakers(size: DynamicTypeSize) {
    check(list(model(.speakers())), "rooms-speakers", size)
  }

  /// At the largest size Radio and Bedroom each stand on a second line. Removing either
  /// must take away the space between lines as well as the height of the button.
  @Test(.enabled(if: Size.target == Size.touch, "only a phone wraps them; runs on GitHub's Mac"))
  func wrappedSpeakerButtonsStandApart() {
    func height(_ view: some View) -> CGFloat {
      let renderer = ImageRenderer(
        content: view.frame(width: 393 - 2 * Space.page).dynamicTypeSize(.accessibility5))
      var height: CGFloat = 0
      renderer.render { size, _ in height = size.height }
      return height
    }

    func controls(_ house: SampleHouse) -> CGFloat {
      let model = model(house)
      let part = model.part(house.id("Kitchen speaker"))!
      return height(SpeakerControls(model: model, part: part))
    }

    let house = SampleHouse.speakers()
    let full = controls(house)
    var noRadio = house
    noRadio.change("Kitchen speaker") { $0.limits.plays = [.next, .together, .step] }
    var noBedroom = house
    noBedroom.change("Bedroom speaker") { $0.reach = .noAnswer }
    let radio = height(Pill("Radio", .pale, id: "radio") {})
    let bedroom = height(Pill("Bedroom", .pale, size: .small, id: "bedroom") {})
    #expect(full - controls(noRadio) >= radio + Space.m - 1)
    #expect(full - controls(noBedroom) >= bedroom + Space.m - 1)
  }

  @Test(arguments: Self.sizes) func aSpeakerHeld(size: DynamicTypeSize) {
    let house = SampleHouse.speakers()
    let model = model(house)
    let sheets = VStack(spacing: Space.xxl) {
      ForEach(["Kitchen speaker", "Bedroom speaker"], id: \.self) { name in
        PartView(model: model, part: model.part(house.id(name))!)
        Hairline()
      }
    }
    check(sheets.padding(Space.page), "held-speaker", size, width: 393, hasMenu: true)
  }

  /// Long names and titles, a radio, a room that did not follow and one that is silent.
  @Test(arguments: Self.sizes) func speakersWithLongNames(size: DynamicTypeSize) {
    let house = SampleHouse.speakersWithLongNames()
    let model = model(house)
    let sheets = VStack(spacing: Space.xxl) {
      RoomsList(model: model)
      Hairline()
      ForEach(["Children’s room speaker", "Workshop speaker"], id: \.self) { name in
        PartView(model: model, part: model.part(house.id(name))!).padding(.horizontal, Space.page)
        Hairline()
      }
    }
    check(sheets.padding(.bottom, Space.page), "speakers-long", size, width: 393, hasMenu: true)
  }

  // MARK: Adding

  @Test(arguments: Self.sizes) func adding(size: DynamicTypeSize) {
    var house = SampleHouse.design()
    house.change { $0.candidates = SampleHouse.heard }
    let rooms = model(house)
    let list = AddingModel(rooms: rooms)
    let steps = AddingModel(rooms: rooms)
    steps.show(.alexa)
    let code = AddingModel(rooms: rooms)
    code.choose(SampleHouse.heard[0])
    for (model, name) in [(list, "add-list"), (steps, "add-steps"), (code, "add-code")] {
      check(step(rooms, model), name, size, width: 393)
    }
  }

  private struct NoPages: NewDevices {
    func take(_ add: @escaping @MainActor (String) async -> Bool) async throws {}
  }

  @Test(
    .enabled(if: Size.target == Size.touch, "only a phone adds them; runs on GitHub's Mac"),
    arguments: Self.sizes)
  func addingWithTheIPhone(size: DynamicTypeSize) {
    let rooms = model(SampleHouse.design())
    let page = step(rooms, AddingModel(rooms: rooms)).environment(\.newDevices, NoPages())
    check(page, "add-new", size, width: 393)
  }

  /// The server waits for the button of a bridge, and only the owner can press it.
  @Test(arguments: Self.sizes) func button(size: DynamicTypeSize) {
    let rooms = model(SampleHouse.design())
    let bridge = HouseCandidate(
      key: "hue:ecb5fafffe0a1b2c", driver: "hue", sign: "hue", shown: "Hue Bridge", way: .nothing,
      says: "A Hue bridge.", isNew: false, maker: "Philips Hue")
    let adding = AddingModel(rooms: rooms)
    adding.choose(bridge)
    check(step(rooms, adding), "add-button", size, width: 393)
  }

  @Test func addedOrNot() async throws {
    var house = SampleHouse.small()
    let host = StandInHouse(house.view)
    let rooms = RoomsModel(
      host: host, clock: HeldClock(), calendar: greenwich, now: { SampleHouse.now })
    rooms.show(house.view)
    let adding = AddingModel(rooms: rooms)
    house.room("Bedroom") { $0.part("Lamp", .plug, [(.power, .string("off"))]) }
    host.view = house.view
    adding.add(nil, code: "34970112332")
    try await eventually("added") { if case .added = adding.step { true } else { false } }
    check(step(rooms, adding), "add-added", width: 393, hasMenu: true)

    host.pairing = HousePairAnswer(
      state: .wrongCode,
      words: "That code did not work. Open pairing mode again; a code lasts 15 minutes.")
    adding.add(nil, code: "34970112332")
    try await eventually("failed") { if case .failed = adding.step { true } else { false } }
    check(step(rooms, adding), "add-failed", width: 393)
  }

  private func step(_ rooms: RoomsModel, _ model: AddingModel) -> some View {
    AddingStep(
      rooms: rooms, model: model, camera: { _ in AnyView(Color.clear) }, isTyping: .constant(false)
    ) {}
    .padding(.bottom, Space.xl)
  }

  // MARK: Signs

  /// The system has every sign that a tile can show, whatever the thing is.
  @Test func everySignIsOneOfTheSystem() {
    var signs = HouseIcon.symbols.map(\.symbol) + [HouseIcon.silent, HouseIcon.unknown]
    signs += HouseKind.known.map { HouseIcon.symbol(kind: $0, icon: "") }
    signs += HomeApp.allCases.map(\.symbol)
    signs += [
      "lock.open", "door.garage.open", "door.sliding.left.hand.closed",
      "door.sliding.left.hand.open", "blinds.horizontal.open", "light.strip.2", "lamp.table",
      "wifi.router", "square.split.2x2", "square.dashed", "qrcode",
    ]
    for sign in signs { #expect(Compat.symbolExists(sign), "\(sign)") }
  }
}
