import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// All of the house on one page: one sentence that says how it is, and every room with its things.
public struct RoomsPage: View {
  private let model: RoomsModel
  private let bot: String?
  private let talk: () -> Void
  @Environment(\.dismiss) private var dismiss

  /// `bot` keeps the house. `talk` leads to the talk with it.
  public init(model: RoomsModel, bot: String?, talk: @escaping () -> Void) {
    self.model = model
    self.bot = bot
    self.talk = talk
  }

  public var body: some View {
    ScrollView { RoomsList(model: model).padding(.bottom, Self.foot) }
      .accessibilityIdentifier("rooms")
      .overlay(alignment: .bottom) { if bot != nil { field } }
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
      if model.hasDevices {
        Menu {
          Button("What is connected", systemImage: "wifi.router") { model.showsConnected = true }
        } label: {
          RoundLabel("More", "ellipsis")
        }
        .buttonStyle(.plain).accessibilityIdentifier("rooms.more")
      }
    }
  }

  private var field: some View {
    FieldButton("Tell \(bot ?? "") what to do at home", id: "rooms.talk", action: talk)
      .padding(.horizontal, Space.composer).padding(.bottom, Space.composer)
      .frame(maxWidth: Size.column)
      .frame(maxWidth: .infinity)
      .background(alignment: .bottom) { FlowFade() }
      .ignoresSafeArea(.container, edges: .bottom)
  }

  /// The last line stands clear of the field.
  private static var foot: CGFloat { Size.keyboard + Space.composer }
}

/// The sentence and the rooms, without the bars around them.
struct RoomsList: View {
  let model: RoomsModel
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      Text(verbatim: model.sentence).font(Letters.heading).foregroundStyle(Tint.ink)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, Space.page).padding(.top, Space.l)
        .accessibilityAddTraits(.isHeader).accessibilityIdentifier("rooms.sentence")
      if let part = model.unconfirmed {
        CheckAgain(model: model, part: part)
          .padding(.horizontal, Space.page).padding(.top, Space.m)
      }
      if model.hasDevices {
        ForEach(model.rooms) { room($0) }
        Text(verbatim: model.countLine).font(Letters.small).foregroundStyle(Tint.text2)
          .frame(maxWidth: .infinity).padding(.top, Space.xl)
          .accessibilityIdentifier("rooms.count")
      } else if model.isKnown {
        Pill("Add a device", symbol: "plus", size: .regular, id: "rooms.first") {
          model.isAdding = true
        }
        .padding(.horizontal, Space.page).padding(.top, Space.page)
      }
    }
  }

  @ViewBuilder private func room(_ room: RoomsModel.Room) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      Text(verbatim: room.name).font(Letters.second.semibold).foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
      if let count = model.count(of: room) {
        Text(verbatim: count).font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityIdentifier("count.\(room.name)")
      }
    }
    .padding(.horizontal, Space.page).padding(.top, Corner.menu).padding(.bottom, Space.s)
    TileGrid(across: textSize.isAccessibilitySize ? 1 : Size.House.across, spacing: Space.s) {
      ForEach(room.parts, id: \.id) { part in
        RoomsTile(model.look(of: part)) {
          model.tap(part.id)
        } open: {
          model.opened = part.id
        }
      }
    }
    .padding(.horizontal, Space.l)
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
