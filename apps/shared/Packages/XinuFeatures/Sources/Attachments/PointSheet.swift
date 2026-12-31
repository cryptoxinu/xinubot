import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// A picture on which the owner is about to mark a place: one that goes with their message, or a still of a computer.
struct Pointing: Identifiable {
  let id = UUID()
  let image: Image
  /// In pixels.
  let size: CGSize
  /// What was marked before, from 0 to 1.
  var place: CGPoint?
}

/// One tap says what the owner means with "this" (R-681). Two fingers make the picture larger, as things on the screen of a
/// computer are small on a phone.
struct PointSheet: View {
  let picture: Pointing
  let done: (CGPoint) -> Void
  @State private var port = Viewport()
  @State private var place: CGPoint?
  @Environment(\.dismiss) private var dismiss

  init(_ picture: Pointing, done: @escaping (CGPoint) -> Void) {
    self.picture = picture
    self.done = done
    _place = State(initialValue: picture.place)
  }

  var body: some View {
    VStack(spacing: Space.l) {
      Text("Tap what you mean").font(Letters.heading).foregroundStyle(Tint.ink)
        .accessibilityAddTraits(.isHeader)
      canvas
      VStack(spacing: Space.ten) {
        Pill("Use this place", size: .large, id: "point.use") {
          guard let place else { return }
          done(place)
          dismiss()
        }
        .disabled(place == nil)
        WordButton("Cancel", id: "point.close") { dismiss() }
      }
    }
    .padding(Space.l).padding(.top, Space.m)
    .frame(
      minWidth: Compat.isPhone ? nil : Size.panelWide,
      minHeight: Compat.isPhone ? nil : Size.panelLeast
    )
    .sheetLook()
    .accessibilityElement(children: .contain).accessibilityIdentifier("point")
  }

  private var canvas: some View {
    let whole = port.frame
    return Color.clear
      .overlay {
        ZStack(alignment: .topLeading) {
          picture.image.resizable().interpolation(.high)
            .frame(width: whole.width, height: whole.height)
            .position(x: whole.midX, y: whole.midY)
          if let place {
            PlaceRing()
              .position(
                x: whole.minX + place.x * whole.width, y: whole.minY + place.y * whole.height)
          }
        }
      }
      .clipped(to: .field)
      .contentShape(.rect)
      .overlay { TouchPad(takesKeys: false, hear).accessibilityHidden(true) }
      .onGeometryChange(for: CGSize.self, of: \.size) { port.show(picture.size, in: $0) }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(Text("The picture"))
      .accessibilityValue(place == nil ? Text("No place is marked") : Text("A place is marked"))
      .accessibilityAddTraits(.isImage).accessibilityIdentifier("point.picture")
  }

  private func hear(_ touch: PadTouch) {
    switch touch {
    case .tap(let point): if let there = Self.place(of: point, in: port) { place = there }
    case .pinch(let change, let point): port.pinch(by: change, at: point)
    case .slide(let way), .scroll(_, let way): port.slide(by: way)
    default: break
    }
  }

  /// Nil beside the picture.
  static func place(of point: CGPoint, in port: Viewport) -> CGPoint? {
    port.pixel(point).map {
      CGPoint(x: $0.x / port.picture.width, y: $0.y / port.picture.height)
    }
  }
}

/// Seen on light and on dark ground.
struct PlaceRing: View {
  var body: some View {
    Circle().strokeBorder(Tint.onCamera, lineWidth: Space.hair)
      .background { Circle().stroke(Tint.camera, lineWidth: Space.hair) }
      .frame(width: Size.mark, height: Size.mark)
      .allowsHitTesting(false).accessibilityHidden(true)
  }
}

/// The ring over a picture that fills its frame.
struct MarkedPlace: View {
  let point: PicturePoint

  var body: some View {
    GeometryReader { room in
      PlaceRing().position(x: point.x * room.size.width, y: point.y * room.size.height)
    }
    .allowsHitTesting(false).accessibilityHidden(true)
  }
}
