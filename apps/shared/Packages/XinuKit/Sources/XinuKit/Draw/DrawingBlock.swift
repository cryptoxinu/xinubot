import Look
import SwiftUI
import XinuProtocol

/// A plan of a room with who sits where. A finger carries one to the seat of another, and the two change places.
struct DrawingView: View {
  let block: DrawingBlock
  @Environment(KitModel.self) private var model
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    WithClock { clock in
      KitGroup(title: block.title, aside: block.aside?.amount(clock, in: model.view)) {
        VStack(alignment: .leading, spacing: KitSpace.stats) {
          plan
          if size.isAccessibilitySize {
            // The plan has room for small letters only.
            ListView(block: names).accessibilityHidden(true)
          } else if block.shapes.contains(where: { $0.pick == true }) {
            MeansLine(words: block.means)
          }
          PutBack(block: block.id)
        }
      }
    }
  }

  private var names: ListBlock {
    var list = block.plain
    (list.title, list.aside) = (nil, nil)
    return list
  }

  private var plan: some View {
    HighFor(height: { [shapes = block.shapes] in DrawingPlan(shapes, width: $0).size.height }) {
      GeometryReader { place in
        let plan = DrawingPlan(block.shapes, width: place.size.width)
        if plan.size.width > place.size.width + 1 {
          StripScroll { Room(block: block, plan: plan) }
        } else {
          Room(block: block, plan: plan)
        }
      }
    }
    .frame(maxWidth: KitSize.planWidest)
    // A room is not mirrored where words run from right to left.
    .environment(\.layoutDirection, .leftToRight)
    .dynamicTypeSize(...DynamicTypeSize.xLarge)
  }
}

private struct Room: View {
  let block: DrawingBlock
  let plan: DrawingPlan
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @GestureState private var flight: Flight?

  private static let neighbours = 7

  var body: some View {
    let target = flight.flatMap { plan.landing(of: $0.thing, moved: $0.way) }
    ZStack(alignment: .topLeading) {
      ZStack(alignment: .topLeading) {
        PlanLabels(plan: plan)
        PlanWalls(plan: plan)
        PlanTables(plan: plan)
        ForEach(Array(plan.seats.enumerated()), id: \.offset) { _, seat in
          SeatName(seat: seat, radius: plan.radius)
        }
      }
      .accessibilityHidden(true)
      ForEach(Array(plan.seats.enumerated()), id: \.offset) { place, seat in
        self.seat(seat, place, isTarget: target == place)
      }
    }
    .frame(width: plan.size.width, height: plan.size.height, alignment: .topLeading)
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: spoken))
    .sensoryFeedback(.selection, trigger: target) { $1 != nil }
  }

  /// What else has a name in it.
  private var spoken: String {
    let named = block.shapes.filter { $0.kind != .seat }.compactMap(\.title)
    return ([block.title ?? model.view.title] + named).joined(separator: ", ")
  }

  private func seat(_ seat: DrawingPlan.Seat, _ place: Int, isTarget: Bool) -> some View {
    let way = flight.flatMap { $0.thing == place ? $0.way : nil }
    let side = plan.radius * 2
    return ZStack {
      if way != nil || seat.title == nil {
        GhostLine(outline: Circle(), dash: KitSize.seatDash)
      }
      SeatFace(seat: seat, isLifted: way != nil).inFlight(way)
      if isTarget { Circle().stroke(Tint.ink, lineWidth: KitSize.landing) }
    }
    .frame(width: side, height: side)
    .contentShape(.circle)
    .carried(place, $flight) { land(place, $0) }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: seat.title ?? KitWords.freeSeat))
    .accessibilityValue(Text(verbatim: said(seat, place)))
    .accessibilityActions {
      ForEach(plan.neighbours(of: place, most: Self.neighbours), id: \.self) { other in
        Button(KitWords.swap(with: plan.seats[other].title ?? KitWords.freeSeat)) {
          swap(place, other)
        }
      }
    }
    // It is read in the order of the list and not by where a seat happens to stand.
    .accessibilitySortPriority(Double(plan.seats.count - place))
    .position(seat.centre)
    .zIndex(way == nil ? 0 : 1)
  }

  private func said(_ seat: DrawingPlan.Seat, _ place: Int) -> String {
    [
      KitWords.place(place + 1, of: plan.seats.count),
      seat.isPick ? block.means ?? KitWords.pick : nil,
    ].compactMap(\.self).joined(separator: ", ")
  }

  private func land(_ seat: Int, _ way: CGSize) {
    if let other = plan.landing(of: seat, moved: way) { swap(seat, other) }
  }

  private func swap(_ one: Int, _ other: Int) {
    let ids = block.shapes.filter { $0.kind == .seat }.map { $0.id ?? $0.title ?? "" }
    withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
      model.arrange(block.id, as: Rules.swapped(ids, one, other))
    }
  }
}

/// The first letter of a name on a disc: the one that stands out in the full colour, the owner in ink.
private struct SeatFace: View {
  let seat: DrawingPlan.Seat
  let isLifted: Bool
  @Environment(\.kitBot) private var bot

  var body: some View {
    if let title = seat.title {
      Text(verbatim: String(title.prefix(1)).uppercased()).letters(.title)
        .foregroundStyle(isLifted ? Tint.ink : words)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .modifier(SeatGround(colour: ground, isLifted: isLifted))
        .padding(isLifted ? -KitSize.seatLift : 0)
    }
  }

  private var ground: Color {
    let tint = BotTint(bot.colour)
    return seat.isPick ? tint.full : seat.isOwn ? Tint.ink : tint.seat
  }
  private var words: Color {
    seat.isPick ? BotTint(bot.colour).wordsOnFull : seat.isOwn ? Tint.onInk : Tint.ink
  }
}

private struct SeatGround: ViewModifier {
  let colour: Color
  let isLifted: Bool

  func body(content: Content) -> some View {
    if isLifted {
      content.lifted(.pop, in: Circle())
    } else {
      content.background(colour, in: .circle)
    }
  }
}

private struct SeatName: View {
  let seat: DrawingPlan.Seat
  let radius: CGFloat

  var body: some View {
    if let title = seat.title {
      let away = radius + KitSize.seatName * 2 / 3
      Text(verbatim: title).letters(.small).foregroundStyle(Tint.text2)
        .lineLimit(1).minimumScaleFactor(KitSize.tileShrink).frame(width: seat.nameWidth)
        .position(x: seat.centre.x, y: seat.centre.y + (seat.isNameAbove ? -away : away))
    }
  }
}

private struct PlanWalls: View {
  let plan: DrawingPlan

  var body: some View {
    ZStack {
      ForEach(Array(plan.rooms.enumerated()), id: \.offset) { _, room in
        RoundedRectangle.kit(min(KitCorner.room, room.width / 2, room.height / 2))
          .stroke(Tint.faint, lineWidth: KitSize.wall)
          .frame(width: room.width, height: room.height).position(x: room.midX, y: room.midY)
      }
      Path { path in
        for wall in plan.walls {
          path.move(to: wall.from)
          path.addLine(to: wall.to)
        }
      }
      .stroke(Tint.faint, style: StrokeStyle(lineWidth: KitSize.wall, lineCap: .round))
      // A door is a gap in what was drawn before it.
      Path { path in
        for door in plan.doors {
          path.move(to: door.from)
          path.addLine(to: door.hinge)
        }
      }
      .stroke(Tint.ink, lineWidth: KitSize.doorway).blendMode(.destinationOut)
    }
    .compositingGroup()
    ForEach(Array(plan.doors.enumerated()), id: \.offset) { _, door in
      DoorLeaf(door: door).stroke(
        Tint.faint, style: StrokeStyle(lineWidth: KitSize.doorLine, dash: KitSize.doorDash))
      if let title = door.title {
        Text(verbatim: title).letters(.small).foregroundStyle(Tint.text2).lineLimit(1).fixedSize()
          .rotationEffect(.degrees(door.isUpright ? -90 : 0)).position(door.name)
      }
    }
  }
}

/// The open door, and the way that it swings.
private struct DoorLeaf: Shape {
  let door: DrawingPlan.Door

  func path(in rect: CGRect) -> Path {
    Path { path in
      path.move(to: door.hinge)
      path.addLine(to: door.leaf)
      let leaf = CGPoint(x: door.leaf.x - door.hinge.x, y: door.leaf.y - door.hinge.y)
      let turn = leaf.x * door.way.y - leaf.y * door.way.x
      path.addRelativeArc(
        center: door.hinge, radius: hypot(leaf.x, leaf.y),
        startAngle: .radians(atan2(leaf.y, leaf.x)), delta: .degrees(turn < 0 ? -90 : 90))
    }
  }
}

private struct PlanTables: View {
  let plan: DrawingPlan

  var body: some View {
    ForEach(Array(plan.tables.enumerated()), id: \.offset) { _, table in
      let frame = table.frame
      RoundedRectangle.kit(min(KitCorner.table, frame.width / 2, frame.height / 2)).fill(Tint.fill)
        .frame(width: frame.width, height: frame.height).rotationEffect(.degrees(table.turn))
        .overlay {
          if let title = table.title {
            Text(verbatim: title).letters(.small).foregroundStyle(Tint.text2).lineLimit(1)
              .minimumScaleFactor(KitSize.tileShrink).padding(.horizontal, KitSpace.planLabel)
          }
        }
        .position(x: frame.midX, y: frame.midY)
    }
    ForEach(Array(plan.plates.enumerated()), id: \.offset) { _, plate in
      Circle().fill(Tint.raised)
        .overlay { Circle().stroke(Tint.hairline, lineWidth: KitSize.outline) }
        .frame(width: KitSize.plate * 2, height: KitSize.plate * 2).position(plate)
    }
  }
}

private struct PlanLabels: View {
  let plan: DrawingPlan

  var body: some View {
    ForEach(Array(plan.labels.enumerated()), id: \.offset) { _, label in
      Text(verbatim: label.title).letters(.small).foregroundStyle(Tint.text2).lineLimit(1)
        .minimumScaleFactor(KitSize.tileShrink).padding(.horizontal, KitSpace.planLabel)
        .frame(minWidth: label.width, minHeight: KitSize.planLabel)
        .background(Tint.fill, in: .kit(KitCorner.planLabel))
        .frame(maxWidth: plan.size.width).position(label.centre)
    }
  }
}
