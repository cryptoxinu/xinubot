import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// The scenes on the page of the rooms: a tap sets one, and what came of it stands below for a while.
struct SceneRow: View {
  let arranging: Arranging

  var body: some View {
    if !arranging.scenes.isEmpty {
      VStack(alignment: .leading, spacing: Space.s) {
        Sentence(gap: Space.m) {
          ForEach(arranging.scenes, id: \.id) { scene in
            Pill(.pale, size: .small, id: "scene.\(scene.name)") {
              arranging.run(scene)
            } words: {
              PillWords(title: Text(verbatim: scene.name))
            }
            .disabled(arranging.running.contains(scene.id))
            .accessibilityHint("Sets this scene")
          }
        }
        if let said = arranging.said {
          Text(verbatim: said).font(Letters.second).foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("scene.said")
        }
      }
      .onDisappear { arranging.forget() }
    }
  }
}

/// Every room, group and scene, each with what can be changed in it. A change goes out at once, and nothing has to be
/// saved at the end.
public struct RoomsArrange: View {
  private let model: RoomsModel
  @State private var opened: String?
  @State private var newName = ""
  /// The house elsewhere that a new scene is of. Nil: that of the server.
  @State private var home: DeviceId?
  @State private var asks: HouseGroup?
  @Environment(\.dismiss) private var dismiss

  public init(model: RoomsModel) { self.init(model: model, opened: nil) }
  init(model: RoomsModel, opened: String?) {
    self.model = model
    _opened = State(initialValue: opened)
  }

  private var arranging: Arranging { model.arranging }

  public var body: some View {
    Group {
      if Compat.isPhone {
        page
      } else {
        page.safeAreaBar(edge: .top, spacing: 0) { header }
          .frame(width: Size.Mac.connected.width, height: Size.Mac.connected.height)
      }
    }
    .confirmationDialog(
      "Remove \(asks?.name ?? "")?",
      isPresented: Binding(get: { asks != nil }, set: { if !$0 { asks = nil } }),
      titleVisibility: .visible, presenting: asks
    ) { group in
      Button("Remove", role: .destructive) { Task { await arranging.remove(group) } }
    } message: { _ in
      Text("Its things stay in Rooms, as they are now. A rule that uses it no longer sets it.")
    }
  }

  private var page: some View {
    ScrollView { content.padding(.bottom, Space.xl) }.accessibilityIdentifier("arrange")
  }

  /// A sheet of the Mac cannot be pulled down.
  private var header: some View {
    HeaderBar {
      RoundButton("Close", "xmark", id: "arrange.close") { dismiss() }
        .keyboardShortcut(.cancelAction)
      TitlePill("Rooms and scenes")
    }
    .padding(.bottom, Space.tight)
  }

  /// Without the bars around it.
  var content: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      if Compat.isPhone {
        Text("Rooms and scenes").titleLetters().foregroundStyle(Tint.ink)
          .padding(.horizontal, Space.page).padding(.top, Space.xxl)
          .accessibilityAddTraits(.isHeader)
      }
      if let words = arranging.words {
        Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true)
          .padding(.horizontal, Space.page).accessibilityIdentifier("arrange.words")
      }
      section("Scenes") {
        ForEach(arranging.scenes, id: \.id) { group($0) }
        save.padding(.horizontal, Space.page).padding(.top, Space.s)
      }
      if !arranging.groups.isEmpty {
        section("Groups") { ForEach(arranging.groups, id: \.id) { group($0) } }
      }
      section("Rooms") { ForEach(model.rooms.filter { !$0.id.isEmpty }) { room($0) } }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .disabled(arranging.isBusy)
  }

  private func section(
    _ title: LocalizedStringKey, @ViewBuilder rows: () -> some View
  ) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel(title)
      rows()
    }
  }

  // MARK: A new scene

  private var save: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      Text("Set the lights, plugs and blinds as you like them, and give that a name.")
        .font(Letters.second).foregroundStyle(Tint.text2)
        .fixedSize(horizontal: false, vertical: true)
      if !model.houses.isEmpty {
        Sentence {
          Text("Save it for").font(Letters.message).foregroundStyle(Tint.ink)
          InlinePill(model.houseName(chosen) ?? "Home", id: "scene.house") {
            ForEach(model.houses, id: \.name) { house in
              Button(house.name) { home = house.home }
            }
          }
        }
      }
      TextField("Name of the scene", text: $newName).font(Letters.message).entryLook()
        .onSubmit(saveScene).accessibilityIdentifier("scene.name")
      Pill("Save how it is now", .pale, id: "scene.save", action: saveScene)
        .disabled(newName.allSatisfy(\.isWhitespace))
    }
  }

  /// One that is gone since is none that is saved for: then it is that of the server, as the page says.
  private var chosen: DeviceId? { model.houses.first { $0.home == home }?.home }

  private func saveScene() {
    let house = chosen
    Task { if await arranging.save(newName, in: house) { newName = "" } }
  }

  // MARK: One of them

  /// A row that opens in its place.
  private func row(
    _ id: String, _ name: String, line: String, symbol: String,
    @ViewBuilder inside: () -> some View
  ) -> some View {
    let isOpen = opened == id
    return VStack(alignment: .leading, spacing: Space.m) {
      Button {
        opened = isOpen ? nil : id
      } label: {
        ListRow(Text(verbatim: name), line: Text(verbatim: line), isBeside: true) {
          Tile(symbol)
        } end: {
          Image(systemName: isOpen ? "chevron.up" : "chevron.down").font(Letters.chevron)
            .accessibilityHidden(true)
        }
      }
      .buttonStyle(RowStyle())
      .accessibilityIdentifier("arrange.\(name)")
      .accessibilityValue(isOpen ? Text("Open") : Text("Closed"))
      if isOpen {
        VStack(alignment: .leading, spacing: Space.l) { inside() }
          .padding(.horizontal, Space.page).padding(.bottom, Space.l)
      }
    }
  }

  private func group(_ group: HouseGroup) -> some View {
    let isScene = group.kind == .scene
    let parts = arranging.parts(of: group)
    return row(
      group.id, group.name, line: arranging.line(of: group),
      symbol: isScene ? "sparkles" : "square.stack"
    ) {
      if isScene {
        Pill("Set it now", id: "group.run") { arranging.run(group) }
          .disabled(arranging.running.contains(group.id) || parts.isEmpty)
      } else if arranging.canSwitch(group) {
        HStack(spacing: Space.s) {
          Pill("All on", id: "group.on") { arranging.turn(group, on: true) }
          Pill("All off", .pale, id: "group.off") { arranging.turn(group, on: false) }
        }
        .disabled(arranging.running.contains(group.id))
      }
      VStack(alignment: .leading, spacing: Space.s) {
        Text(parts.count > 1 ? "In it. A tap takes one out." : "In it")
          .font(Letters.second).foregroundStyle(Tint.text2)
        Sentence(gap: Space.m) {
          ForEach(parts, id: \.id) { part in
            Pill(.pale, size: .small, id: "group.has.\(part.name)") {
              Task { await arranging.take(part.id, outOf: group) }
            } words: {
              PillWords(title: Text(verbatim: part.name), symbol: "checkmark")
            }
            // The last one stays.
            .disabled(parts.count < 2)
            .accessibilityHint("Takes it out of \(group.name)")
          }
          let others = arranging.others(for: group)
          if !others.isEmpty {
            InlinePill("Add a thing", id: "group.add") {
              ForEach(others, id: \.id) { part in
                Button {
                  Task { await arranging.take(part, into: group) }
                } label: {
                  Text(verbatim: called(part))
                }
              }
            }
          }
        }
      }
      Renaming(name: group.name) { await arranging.rename(group, to: $0) }
      WordButton(isScene ? "Remove this scene" : "Remove this group", .danger, id: "group.remove") {
        asks = group
      }
    }
  }

  /// Two rooms may each have a ceiling light.
  private func called(_ part: HousePart) -> String {
    model.roomName(of: part).map { "\(part.name), \($0)" } ?? part.name
  }

  private func room(_ room: RoomsModel.Room) -> some View {
    row(
      room.id, room.name,
      line: room.parts.isEmpty ? "Nothing here yet" : RoomsModel.things(room.parts.count),
      symbol: "square.split.2x2"
    ) {
      ActRow {
        WordButton("Move up", .ink, id: "room.up") {
          Task { await arranging.move(room, by: -1) }
        }
        .disabled(!arranging.canMove(room, by: -1))
        WordButton("Move down", .ink, id: "room.down") {
          Task { await arranging.move(room, by: 1) }
        }
        .disabled(!arranging.canMove(room, by: 1))
      }
      Renaming(name: room.name) { await arranging.rename(room, to: $0) }
    }
  }
}

/// A field with the name as it is, and the way to keep another one.
private struct Renaming: View {
  let name: String
  let keep: (String) async -> Bool
  @State private var typed = ""

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      TextField("Name", text: $typed).font(Letters.message).entryLook()
        .onSubmit(send).accessibilityIdentifier("arrange.name")
      if isOther { Pill("Keep this name", .pale, id: "arrange.rename", action: send) }
    }
    .onChange(of: name, initial: true) { typed = name }
  }

  private var isOther: Bool {
    let bare = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    return !bare.isEmpty && bare != name
  }
  private func send() {
    guard isOther else { return }
    Task { if await !keep(typed) { typed = name } }
  }
}
