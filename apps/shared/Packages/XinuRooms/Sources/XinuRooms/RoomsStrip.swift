import Look
import SwiftUI
import XinuProtocol

/// The house on Home, as soon as there is a device: what the owner switches, and the way to all rooms.
public struct RoomsStrip: View {
  private let model: RoomsModel
  private let openRooms: () -> Void
  @State private var taps = 0
  @Environment(\.dynamicTypeSize) private var textSize

  public init(model: RoomsModel, openRooms: @escaping () -> Void) {
    self.model = model
    self.openRooms = openRooms
  }

  public var body: some View {
    let looks = model.often.map { model.look(of: $0) }
    let isLargest = textSize.isAccessibilitySize
    VStack(alignment: .leading, spacing: Space.xs) {
      Button(action: openRooms) { head(looks) }
        .buttonStyle(RowStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens all rooms")
        .accessibilityIdentifier("strip.rooms")
      TileGrid(across: isLargest ? 2 : looks.count + 1, spacing: isLargest ? Space.s : 0) {
        ForEach(looks) { look in
          Button {
            taps += 1
            model.tap(look.id)
          } label: {
            StripCell(name: look.name) {
              KindDisc(look.symbol, look.look, isWaiting: look.isWaiting, place: .strip)
            }
          }
          .buttonStyle(HoldStyle { model.opened = look.id })
          .houseSpeech(look) {
            model.tap(look.id)
          } open: {
            model.opened = look.id
          }
          .accessibilityIdentifier("strip.\(look.name)")
        }
        Button(action: openRooms) {
          StripCell(name: "All rooms") { KindDisc("chevron.right", .off, place: .strip) }
        }
        .buttonStyle(RowStyle())
        .accessibilityIdentifier("strip.all")
      }
    }
    .padding(.horizontal, Space.s).padding(.top, Space.xs).padding(.bottom, Space.m)
    .ground(.card)
    .sensoryFeedback(.impact(weight: .light), trigger: taps)
    .padding(.horizontal, Space.l).padding(.bottom, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("strip")
  }

  /// What did not happen is said here, for the discs have no line of their own.
  private func head(_ looks: [TileLook]) -> some View {
    let note = looks.first(where: \.isNote).map { $0.names ? $0.line : "\($0.name): \($0.line)" }
    let title = Text("Rooms").font(Letters.second.semibold).foregroundStyle(Tint.ink)
    let line = Text(verbatim: note ?? model.shortLine).font(Letters.small)
      .foregroundStyle(Tint.text2)
    return ViewThatFits(in: .horizontal) {
      HStack(alignment: .firstTextBaseline, spacing: Space.s) {
        title
        Spacer(minLength: 0)
        line.lineLimit(1)
      }
      VStack(alignment: .leading, spacing: 0) {
        title
        line
      }
    }
    .frame(maxWidth: .infinity, minHeight: Size.target, alignment: .leading)
    .padding(.horizontal, Space.s)
  }
}

private struct StripCell<Disc: View>: View {
  let name: String
  @ViewBuilder let disc: Disc

  var body: some View {
    VStack(spacing: Space.tight) {
      disc
      Text(verbatim: name).font(Letters.stripName).foregroundStyle(Tint.text2)
        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
    }
    .padding(.horizontal, Space.hair)
    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
  }
}
