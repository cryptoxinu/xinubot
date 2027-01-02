import Look
import MapKit
import SwiftUI
import XinuProtocol

/// Stops in their order, on the ground of the system's map. The kit draws the stops and the way itself.
struct MapBlockView: View {
  let block: MapBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.kitLeads) private var leads
  @Environment(\.dynamicTypeSize) private var size
  @State private var width: CGFloat = 0

  /// At the head of a card a map goes from edge to edge, and the card itself has the corners.
  private var isHead: Bool { form == .card && leads }

  var body: some View {
    WithClock { clock in
      // Over a map at the head of a card nothing stands, and the title of the card is under it.
      KitGroup(
        title: isHead ? nil : block.title,
        aside: isHead ? nil : block.aside?.amount(clock, in: model.view)
      ) {
        VStack(alignment: .leading, spacing: KitSpace.heading) {
          map(clock)
          if let rows {
            ListView(block: rows).accessibilityHidden(true)
              .padding(.horizontal, isHead ? KitSpace.edgeSide : 0)
              .padding(.top, isHead ? KitSpace.heading : 0)
          }
        }
      }
    }
  }

  private func map(_ clock: Clock) -> some View {
    HighFor(height: { [high] _ in high }) {
      GeometryReader { place in
        MapGround(
          block: block, plan: MapPlan(block, in: place.size), size: place.size, clock: clock)
      }
    }
    .onGeometryChange(for: CGFloat.self, of: { $0.size.width }) { width = $0 }
    .clipShape(.kit(isHead ? 0 : KitCorner.picture))
    .environment(\.layoutDirection, .leftToRight)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }

  private var high: CGFloat { form == .card ? KitSize.mapInCard : KitSize.map }

  /// The stops where they say more than a map can show, where one of its names has no room, and where its letters are too
  /// small to read.
  private var rows: ListBlock? {
    guard size.isAccessibilitySize || form != .card && (saysMore || hasNameless) else { return nil }
    var list = block.plain
    (list.title, list.aside) = (nil, nil)
    return list
  }
  private var saysMore: Bool {
    block.stops.contains { $0.place != nil || $0.at != nil || $0.spot == nil }
  }
  private var hasNameless: Bool {
    guard width > 0 else { return false }
    let plan = MapPlan(block, in: CGSize(width: width, height: high))
    return plan.marks.contains { $0.label == nil }
  }
}

private struct MapGround: View {
  let block: MapBlock
  let plan: MapPlan
  let size: CGSize
  let clock: Clock
  @Environment(KitModel.self) private var model
  @Environment(\.kitIsPicture) private var isPicture
  /// The owner asked for the map of a view that nobody checked.
  @State private var isAsked = false

  private var isUnchecked: Bool { !MapPlan.fetchesUnasked(model.view) }
  /// So much of the world the map of the system does not show in one piece.
  private var isTooFar: Bool { max(plan.world.width, plan.world.height) > 0.4 }

  var body: some View {
    ZStack(alignment: .topLeading) {
      if isPicture || isTooFar || isUnchecked && !isAsked {
        Sketch()
      } else {
        SystemGround(world: plan.world)
      }
      way.accessibilityHidden(true)
      ForEach(Array(plan.marks.enumerated()), id: \.offset) { _, mark in
        if let label = mark.label {
          StopLabel(words: block.stops[mark.stop].title, label: label)
        }
      }
      .accessibilityHidden(true)
      if plan.marks.count == block.stops.count {
        pins
      } else {
        // A card may have no list below the map. Read the whole trip here, including stops without a pin.
        pins.accessibilityRepresentation {
          VStack {
            ForEach(block.stops.indices, id: \.self) { place in
              Text(verbatim: block.stops[place].title)
                .accessibilityValue(Text(verbatim: said(place)))
            }
          }
        }
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .overlay(alignment: .bottomTrailing) {
      if isUnchecked, !isAsked, !isTooFar {
        Pill(.pale, size: .small, id: "kit.showMap") {
          isAsked = true
        } words: {
          Text(verbatim: KitWords.showMap)
        }
        .background(Tint.raised, in: .capsule).padding(Space.s)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: block.title ?? KitWords.map))
  }

  private var pins: some View {
    ZStack {
      ForEach(plan.marks, id: \.stop) { mark in
        StopDisc(stop: block.stops[mark.stop]).position(mark.point)
          .accessibilityElement(children: .ignore)
          .accessibilityLabel(Text(verbatim: block.stops[mark.stop].title))
          .accessibilityValue(Text(verbatim: said(mark.stop)))
          .accessibilitySortPriority(Double(block.stops.count - mark.stop))
      }
    }
  }

  private var way: some View {
    let line = Path { $0.addLines(plan.route) }
    return ZStack {
      line.stroke(Tint.raised, style: style(KitSize.routeCasing))
      line.stroke(KitTone.full, style: style(KitSize.route))
    }
  }

  private func style(_ width: CGFloat) -> StrokeStyle {
    StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round)
  }

  private func said(_ place: Int) -> String {
    let stop = block.stops[place]
    return [
      block.route == true ? KitWords.place(place + 1, of: block.stops.count) : nil,
      stop.state.map(KitWords.state), stop.at.map { clock.long(clock.stamp($0)) }, stop.place,
    ].compactMap(\.self).joined(separator: ", ")
  }
}

/// The map of the system, standing still: only what lies under the stops.
private struct SystemGround: View {
  let world: CGRect

  var body: some View {
    let whole = MKMapRect.world
    let seen = MKMapRect(
      x: world.minX * whole.width, y: world.minY * whole.height, width: world.width * whole.width,
      height: world.height * whole.height)
    Map(position: .constant(.rect(seen)), interactionModes: []) {}
      .mapStyle(.standard(elevation: .flat, emphasis: .muted, pointsOfInterest: .excludingAll))
      .mapControlVisibility(.hidden)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }
}

/// Land with streets that are nowhere: it says "a map" and shows no place.
private struct Sketch: View {
  var body: some View {
    KitGround.land.overlay {
      Streets().stroke(KitGround.street, lineWidth: KitSize.mapGrid)
    }
    .accessibilityHidden(true)
  }
}

private struct Streets: Shape {
  func path(in rect: CGRect) -> Path {
    let step = KitSize.stopHalo
    let lean = rect.height / 8
    return Path { path in
      for x in stride(from: rect.minX, through: rect.maxX + lean, by: step) {
        path.move(to: CGPoint(x: x, y: rect.minY))
        path.addLine(to: CGPoint(x: x - lean, y: rect.maxY))
      }
      for y in stride(from: rect.minY, through: rect.maxY + lean, by: step) {
        path.move(to: CGPoint(x: rect.minX, y: y))
        path.addLine(to: CGPoint(x: rect.maxX, y: y - lean))
      }
    }
  }
}

private struct StopDisc: View {
  let stop: Stop

  var body: some View {
    let side = MapPlan.side(stop)
    let isReached = stop.state == .done || stop.state == .now
    ZStack {
      if stop.state == .now {
        Circle().fill(KitTone.full).opacity(KitFade.halo)
          .frame(width: KitSize.stopHalo, height: KitSize.stopHalo)
      }
      Circle().fill(isReached ? AnyShapeStyle(KitTone.full) : AnyShapeStyle(Tint.ink))
        .frame(width: side, height: side)
        .background { Circle().fill(Tint.onCamera).padding(-KitSize.stopRim) }
    }
  }
}

private struct StopLabel: View {
  let words: String
  let label: MapPlan.Label

  var body: some View {
    Text(verbatim: words).letters(.caption).foregroundStyle(Tint.ink).lineLimit(1)
      .minimumScaleFactor(KitSize.tileShrink)
      .padding(.horizontal, KitSpace.mapLabel).frame(minHeight: KitSize.mapLabel)
      .lifted(.card, in: Capsule())
      // Its room is a little wider than its letters, and it stays close to its stop.
      .frame(width: label.frame.width, height: label.frame.height, alignment: alignment)
      .position(x: label.frame.midX, y: label.frame.midY)
  }

  private var alignment: Alignment {
    switch label.side {
    case .left: .trailing
    case .right: .leading
    case .below: .top
    case .above: .bottom
    }
  }
}
