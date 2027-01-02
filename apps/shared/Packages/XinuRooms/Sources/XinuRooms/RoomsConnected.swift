import Look
import SwiftUI
import XinuCompat
import XinuProtocol
import XinuSync

/// What the house reaches its things through, and the way to take one out of it.
public struct RoomsConnected: View {
  private let model: RoomsModel
  @State private var asks: Connected?
  @State private var words: String?
  @Environment(\.dismiss) private var dismiss

  public init(model: RoomsModel) { self.model = model }

  public var body: some View {
    Group {
      if Compat.isPhone {
        list
      } else {
        list.safeAreaBar(edge: .top, spacing: 0) { header }
          .frame(width: Size.Mac.connected.width, height: Size.Mac.connected.height)
      }
    }
    .confirmationDialog(
      "Remove \(asks?.name ?? "")?", isPresented: isAsking, titleVisibility: .visible,
      presenting: asks
    ) { thing in
      Button("Remove", role: .destructive) { remove(thing) }
    } message: { thing in
      Text(verbatim: thing.warning)
    }
  }

  private var list: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        if Compat.isPhone {
          Text("What is connected").titleLetters().foregroundStyle(Tint.ink)
            .padding(.horizontal, Space.page).padding(.top, Space.xxl).padding(.bottom, Space.m)
            .accessibilityAddTraits(.isHeader)
        }
        if let words {
          Text(verbatim: words).font(Letters.second).foregroundStyle(Tint.text2)
            .padding(.horizontal, Space.page).padding(.bottom, Space.m)
            .accessibilityIdentifier("connected.words")
        }
        ForEach(model.connected) { thing in
          ListRow(Text(verbatim: thing.name), line: Text(verbatim: thing.line)) {
            Tile(thing.symbol)
          } end: {
            if !thing.isOfAccount {
              WordButton("Remove", .danger, id: "connected.remove") { asks = thing }
            }
          }
        }
      }
      .padding(.bottom, Space.xl)
    }
    .accessibilityIdentifier("connected")
  }

  /// A sheet of the Mac cannot be pulled down.
  private var header: some View {
    HeaderBar {
      RoundButton("Close", "xmark", id: "connected.close") { dismiss() }
        .keyboardShortcut(.cancelAction)
      TitlePill("What is connected")
    }
    .padding(.bottom, Space.tight)
  }

  private var isAsking: Binding<Bool> {
    Binding(get: { asks != nil }, set: { if !$0 { asks = nil } })
  }

  private func remove(_ thing: Connected) {
    Task { words = await model.remove(thing) }
  }
}

/// A bridge with all behind it, or a device that has its own way to the server.
struct Connected: Identifiable, Equatable {
  let id: String
  let name: String
  let line: String
  let symbol: String
  let warning: String
  /// Its account would bring it back. It leaves with that, in Connections.
  var isOfAccount = false
}

extension RoomsModel {
  var connected: [Connected] {
    guard let view else { return [] }
    let bridges = view.links.filter { $0.kind != .fabric }
    let behind = Set(bridges.map(\.id))
    let own = Dictionary(
      grouping: view.parts.filter { !behind.contains($0.link ?? "") }, by: \.device)
    return bridges.map { link in
      let things = Self.things(link.devices)
      return Connected(
        id: link.id, name: link.name,
        line: [houseName(link.home), things, link.reach == .ok ? nil : "no answer"]
          .compactMap(\.self).joined(separator: " · "), symbol: "wifi.router",
        warning: "It takes \(things) out of Rooms. They stay in the app of the bridge.")
    }
      + rooms.flatMap(\.parts).compactMap { part in
        guard let parts = own[part.device], parts.map(\.id).min() == part.id else { return nil }
        let room = roomName(of: part) ?? "No room yet"
        return Connected(
          id: part.device, name: part.name,
          line: part.ofAccount == true ? "\(room) · remove it in Connections" : room,
          symbol: HouseIcon.symbol(part), warning: Self.leaves, isOfAccount: part.ofAccount == true)
      }
      // They have not said what they are, so they have no tile.
      + bare.map { device in
        Connected(
          id: device.id, name: device.name,
          line: [
            view.rooms.first { $0.id == device.room }?.name ?? "No room yet",
            houseName(device.home),
          ].compactMap(\.self).joined(separator: ", "),
          symbol: HouseIcon.symbol(kind: device.kind, icon: "", name: device.name),
          warning: Self.leaves)
      }
  }

  private static let leaves = "It leaves Rooms, and everything that uses it here stops."

  /// Returns what is left to say when it is gone, or why it is not.
  func remove(_ thing: Connected) async -> String? {
    do {
      let answer = try await host.removeDevice(thing.id)
      await readAgain()
      return answer.words ?? "\(thing.name) is removed."
    } catch { return AddingModel.words(error) }
  }
}
