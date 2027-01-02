import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// All of the house on one page: one sentence that says how it is, and every room with its things.
public struct RoomsPage: View {
  private let model: RoomsModel
  private let bot: String?
  private let home: HomeDesk?
  private let talk: () -> Void
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize
  @State private var fieldHeight: CGFloat = 0

  /// `bot` keeps the house, and `talk` leads to the talk with it. `home`: this device goes where its owner goes.
  public init(
    model: RoomsModel, bot: String?, home: HomeDesk? = nil, talk: @escaping () -> Void
  ) {
    self.model = model
    self.bot = bot
    self.home = home
    self.talk = talk
  }

  public var body: some View {
    ScrollView { RoomsList(model: model).padding(.bottom, foot) }
      .accessibilityIdentifier("rooms")
      .overlay(alignment: .bottom) { if bot != nil { field } }
      .onAppear { model.opens() }
      .onDisappear { if !Compat.isPhone { model.opened = nil } }
      .safeAreaBar(edge: .top, spacing: 0) { header.padding(.bottom, Space.tight) }
      .background(Tint.canvas)
  }

  private var header: some View {
    HeaderBar {
      if Compat.isPhone {
        RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
      }
      TitlePill("Rooms")
    } trailing: {
      RoundButton("Add a device", "plus", id: "rooms.add") { model.isAdding = true }
      if home != nil || model.hasDevices || !model.connected.isEmpty || model.homeMark != nil {
        Menu {
          if home != nil {
            Button("When I am home", systemImage: "house") { model.showsHome = true }
          }
          if model.hasDevices {
            Button("Rooms and scenes", systemImage: "square.split.2x2") {
              model.arranging.isOpen = true
            }
          }
          if let mark = model.homeMark {
            Button("Forget this network", systemImage: "wifi.slash", role: .destructive) {
              model.forgetHome(mark)
            }
            .disabled(model.isSayingHome).accessibilityIdentifier("rooms.forgetNetwork")
          }
          if !model.connected.isEmpty {
            Button("What is connected", systemImage: "wifi.router") { model.showsConnected = true }
          }
        } label: {
          RoundLabel("More", "ellipsis")
        }
        .buttonStyle(.plain).accessibilityIdentifier("rooms.more")
      }
    }
  }

  private var field: some View {
    FieldButton(words, id: "rooms.talk", action: talk)
      .padding(.horizontal, Space.composer).padding(.bottom, Space.composer)
      .frame(maxWidth: Size.column)
      .frame(maxWidth: .infinity)
      .onGeometryChange(for: CGFloat.self) {
        $0.size.height
      } action: {
        fieldHeight = $0
      }
      .background(alignment: .bottom) { FlowFade() }
      .ignoresSafeArea(.container, edges: .bottom)
  }

  /// The largest letters leave the page more room than the whole sentence would.
  private var words: String {
    textSize.isAccessibilitySize ? "Tell \(bot ?? "")" : "Tell \(bot ?? "") what to do at home"
  }

  /// The last line stands clear of the field, however high its words make it.
  private var foot: CGFloat { max(Size.keyboard + Space.composer, fieldHeight + Space.l) }
}

/// The sentence and the rooms, without the bars around them.
struct RoomsList: View {
  let model: RoomsModel
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    if Compat.isPhone {
      LazyVStack(alignment: .leading, spacing: 0) { content }
    } else {
      // In the window one grid holds all rooms, so there is nothing to draw later, and a guess at its height is wrong.
      VStack(alignment: .leading, spacing: 0) { content }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  @ViewBuilder private var content: some View {
    Text(verbatim: model.sentence).font(Compat.isPhone ? Letters.heading : Letters.title)
      .foregroundStyle(Tint.ink)
      // At the largest letters the whole sentence would fill the page before the first room.
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      .fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Self.words).padding(.top, Space.l)
      .accessibilityAddTraits(.isHeader).accessibilityIdentifier("rooms.sentence")
    if let network = model.network, network.asks == .changed {
      HomeQuestion(model: model, network: network)
        .padding(.horizontal, Compat.isPhone ? Space.l : Self.words).padding(.top, Space.l)
    } else if let network = model.network, network.asks == .no {
      HomeAfterAll(model: model, network: network)
        .padding(.horizontal, Self.words).padding(.top, Space.m)
    }
    if model.network == nil, let problem = model.homeProblem {
      Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
        .padding(.horizontal, Self.words).padding(.top, Space.m)
    }
    if let part = model.unconfirmed {
      CheckAgain(model: model, part: part)
        .padding(.horizontal, Self.words).padding(.top, Space.m)
    }
    if let left = model.left {
      Pill(left.short, .pale, id: "rooms.adding") { model.isAdding = true }
        .padding(.horizontal, Self.words).padding(.top, Space.m)
    }
    if model.hasDevices {
      SceneRow(arranging: model.arranging)
        .padding(.horizontal, Self.words).padding(.top, Space.m)
      rooms(in: nil)
      ForEach(model.elsewhere, id: \.id) { home in
        head(home)
        rooms(in: home.id)
      }
      Text(verbatim: model.countLine).font(Letters.small).foregroundStyle(Tint.text2)
        .frame(maxWidth: .infinity).padding(.top, Space.xl)
        .accessibilityIdentifier("rooms.count")
    } else if model.isKnown {
      Pill("Add a device", symbol: "plus", size: .regular, id: "rooms.first") {
        model.isAdding = true
      }
      .padding(.horizontal, Self.words).padding(.top, Space.page)
    }
  }

  /// Words begin a little inside the tiles on the phone, and at their edge in the window.
  private static var words: CGFloat { Compat.isPhone ? Space.page : Size.House.side }

  @ViewBuilder private func rooms(in home: DeviceId?) -> some View {
    let rooms = model.rooms(in: home)
    if Compat.isPhone { ForEach(rooms) { room($0) } } else if !rooms.isEmpty { wide(rooms) }
  }

  /// The name of a house elsewhere, and how it is there.
  private func head(_ home: HouseElsewhere) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(verbatim: home.name).font(Letters.heading).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("rooms.house.\(home.name)")
      Text(verbatim: model.sentence(of: home)).font(Letters.second).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("rooms.house.line")
      if let part = model.sum(of: home)?.unknown.first {
        CheckAgain(model: model, part: part).padding(.top, Space.s)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .padding(.horizontal, Self.words).padding(.top, Space.xxl)
  }

  @ViewBuilder private func room(_ room: RoomsModel.Room) -> some View {
    head(room).padding(.horizontal, Size.House.side)
    TileGrid(
      across: textSize.isAccessibilitySize ? 1 : Size.House.across, spacing: Size.House.gap
    ) {
      tiles(room)
    }
    .padding(.horizontal, Size.House.side)
  }

  private func wide(_ rooms: [RoomsModel.Room]) -> some View {
    RoomGrid(
      across: Size.House.across, least: Size.House.leastTile, spacing: Size.House.gap
    ) {
      ForEach(rooms) { room in
        head(room).headOfRoom()
        tiles(room)
      }
    }
    .padding(.horizontal, Size.House.side)
  }

  private func head(_ room: RoomsModel.Room) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Text(verbatim: room.name).font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
      if let count = model.count(of: room) {
        Text(verbatim: count).font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("count.\(room.name)")
      }
    }
    .padding(.horizontal, Space.xs).padding(.top, Corner.menu).padding(.bottom, Space.s)
  }

  private func tiles(_ room: RoomsModel.Room) -> some View {
    ForEach(room.parts, id: \.id) { part in
      RoomsTile(model.look(of: part)) {
        model.tap(part.id)
      } open: {
        model.open(part.id)
      }
      .standsUnder(model, part.id)
    }
  }
}

/// Where the tile of the opened thing stands.
private struct OpenedTile: PreferenceKey {
  static let defaultValue: Anchor<CGRect>? = nil
  static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) {
    value = value ?? nextValue()
  }
}

extension View {
  /// Where an opened thing stands: under this tile. `card` names the card that the tile is on.
  func standsUnder(_ model: RoomsModel?, _ id: PartId, on card: String? = nil) -> some View {
    anchorPreference(key: OpenedTile.self, value: .bounds) {
      model?.opened == id && model?.openedOn == card ? $0 : nil
    }
  }

  /// In the window of the Mac a held thing opens under its tile, wherever in this view that is. On the phone it has a
  /// sheet.
  @ViewBuilder public func opensUnderTile(_ model: RoomsModel?) -> some View {
    if let model, !Compat.isPhone {
      overlayPreferenceValue(OpenedTile.self) { tile in
        if let tile, let id = model.opened {
          GeometryReader { page in
            UnderTile(page[tile]) {
              model.opened = nil
            } content: {
              HeldPart(model: model, id: id)
            }
          }
          .accessibilityIdentifier("part")
        }
      }
    } else {
      self
    }
  }
}

/// Asks the device once how it is.
struct CheckAgain: View {
  let model: RoomsModel
  let part: HousePart
  @State private var asks = false

  var body: some View {
    Pill("Check again", .pale, id: "rooms.check") {
      asks = true
      Task {
        await model.check(part.id)
        asks = false
      }
    }
    .disabled(asks)
  }
}
