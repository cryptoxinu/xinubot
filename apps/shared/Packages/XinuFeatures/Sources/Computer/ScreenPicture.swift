import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// The live picture, with the place where the bot points, and all that the owner does on it.
struct LivePicture: View {
  let model: ComputerModel
  let bot: BotFace
  @Binding var mapper: InputMapper
  let isCovered: Bool
  /// A tap goes to another field of the page there, so what was typed belongs to the old one.
  let tapped: () -> Void
  @State private var showsName = true
  @State private var room = CGSize.zero
  @Environment(\.avatarsHoldStill) private var holdsStill

  var body: some View {
    Color.clear
      .overlay { if let shown = model.picture, !isCovered { drawn(shown) } }
      .clipped()
      .contentShape(.rect)
      .overlay {
        if !isCovered { TouchPad(takesKeys: model.isMine, hear).accessibilityHidden(true) }
      }
      .onGeometryChange(for: CGSize.self, of: \.size) { size in
        room = size
        fit()
      }
      .onChange(of: size, initial: true) { fit() }
      .onChange(of: model.isMine, initial: true) { _, isMine in
        mapper.letGo()
        mapper.port.reset(to: isMine && Compat.isPhone ? Viewport.inControl : 1)
      }
      // Where nothing moves the name stays too, or a picture of this would show it or not by how soon it was taken. The
      // app holds still also while nobody is there, and then the time begins when somebody is.
      .task(id: holdsStill) {
        guard !holdsStill, (try? await Task.sleep(for: Self.nameStays)) != nil else { return }
        showsName = false
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(
        [
          "The screen of the computer", ComputerWords.site(model.picture?.meta.origin),
        ].compactMap(\.self).joined(separator: ", ")
      )
      .accessibilityAddTraits(.isImage)
      .accessibilityIdentifier("computer.picture")
  }

  private static let nameStays: Duration = .seconds(2)

  private var size: CGSize {
    guard let meta = model.picture?.meta else { return .zero }
    return CGSize(width: meta.width, height: meta.height)
  }

  private func fit() {
    // The last size stays while there is no picture, so that the zoom of the owner does too.
    mapper.port.show(size == .zero ? mapper.port.picture : size, in: room)
  }

  private func drawn(_ shown: ComputerModel.Picture) -> some View {
    let place = mapper.port.frame
    return ZStack(alignment: .topLeading) {
      shown.image.resizable().interpolation(.high)
        .frame(width: place.width, height: place.height)
        .position(x: place.midX, y: place.midY)
      if let cursor = shown.meta.cursor, !model.isMine {
        let point = mapper.port.point(CGPoint(x: cursor.x, y: cursor.y))
        ring.position(point)
      }
    }
  }

  private var ring: some View {
    let tint = BotTint(bot.colour)
    return Circle().strokeBorder(tint.full, lineWidth: Space.hair)
      .frame(width: Size.mark, height: Size.mark)
      .overlay(alignment: .top) {
        if showsName {
          Text(verbatim: bot.name).font(Letters.tiny).lineLimit(1).fixedSize()
            .foregroundStyle(tint.onFull)
            .padding(.horizontal, Space.s).padding(.vertical, Space.hair)
            .background(tint.full, in: .capsule)
            .offset(y: Size.mark + Space.xs)
        }
      }
  }

  private func hear(_ touch: PadTouch) {
    guard model.isMine else {
      switch touch {
      case .pinch, .slide: _ = mapper.events(for: touch)
      // Only a picture that is larger than its room moves.
      case .scroll(_, let way): mapper.port.slide(by: way)
      default: break
      }
      return
    }
    if case .tap = touch { tapped() }
    model.act(mapper.events(for: touch))
  }
}

/// Lies where the picture would be while the screen of this device is recorded or mirrored (rule 13 of L54).
struct CaptureCover: View {
  /// Nil where the page there is not to be seen by anyone else, whatever the owner wants.
  let show: (() -> Void)?

  var body: some View {
    VStack(spacing: Space.card) {
      HeroWords(
        title: Text("Covered"),
        line: Text(
          show == nil
            ? "This page is not shown while your screen is recorded or shared."
            : "Your screen is recorded or shared right now."))
      if let show { Pill("Show anyway", .pale, id: "computer.show_anyway", action: show) }
    }
    .padding(Space.xl)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .accessibilityElement(children: .contain).accessibilityIdentifier("computer.covered")
  }
}
