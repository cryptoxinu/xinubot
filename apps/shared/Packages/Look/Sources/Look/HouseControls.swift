import SwiftUI
import XinuCompat

/// A tap acts, a hold opens. It gives way under the finger at once, so that a touch is seen before anything else
/// happens. How long a press was is read from its touches: a busy app never takes a hold for a tap.
public struct HoldStyle: PrimitiveButtonStyle {
  private let hold: () -> Void
  @State private var isPressed = false
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  public init(hold: @escaping () -> Void) { self.hold = hold }

  public func makeBody(configuration: Configuration) -> some View {
    configuration.label.contentShape(.rect)
      .opacity(isPressed ? Fade.pressed : 1)
      .animation(Motion.unless(reduceMotion, Motion.press), value: isPressed)
      .onPress(tap: { configuration.trigger() }, hold: hold, pressing: { isPressed = $0 })
  }
}

/// Things of one size side by side, as many as `across`, and one below the other at the largest text sizes. All of one
/// line are as high as the highest of them.
public struct TileGrid: Layout {
  private let across: Int
  private let spacing: CGFloat

  public init(across: Int, spacing: CGFloat) {
    self.across = max(1, across)
    self.spacing = spacing
  }

  private func share(_ width: CGFloat) -> CGFloat {
    (width - spacing * CGFloat(across - 1)) / CGFloat(across)
  }

  private func heights(_ width: CGFloat, _ subviews: Subviews) -> [CGFloat] {
    let offer = ProposedViewSize(width: share(width), height: nil)
    return stride(from: 0, to: subviews.count, by: across).map { first in
      subviews[first..<min(first + across, subviews.count)]
        .map { $0.sizeThatFits(offer).height }.max() ?? 0
    }
  }

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    let width = proposal.width ?? 0
    let heights = heights(width, subviews)
    return CGSize(
      width: width,
      height: heights.reduce(0, +) + spacing * CGFloat(max(0, heights.count - 1)))
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let width = share(bounds.width)
    var y = bounds.minY
    for (line, height) in heights(bounds.width, subviews).enumerated() {
      for column in 0..<across where line * across + column < subviews.count {
        subviews[line * across + column].place(
          at: CGPoint(x: bounds.minX + (width + spacing) * CGFloat(column), y: y),
          proposal: ProposedViewSize(width: width, height: height))
      }
      y += height + spacing
    }
  }
}

/// The rooms of a wide page. All tiles have one width, a room takes as many columns as it has tiles, and rooms that fit
/// share a line. A narrow window has fewer columns and never narrower tiles.
public struct RoomGrid: Layout {
  private let across: Int
  private let least: CGFloat
  private let spacing: CGFloat

  public init(across: Int, least: CGFloat, spacing: CGFloat) {
    self.across = across
    self.least = least
    self.spacing = spacing
  }

  fileprivate struct IsHead: LayoutValueKey { static let defaultValue = false }

  private struct Room {
    let head: Int
    var tiles: [Int] = []
  }

  /// Every head begins a room, and the tiles after it stand in it.
  private func rooms(_ subviews: Subviews) -> [Room] {
    subviews.indices.reduce(into: []) { rooms, index in
      if subviews[index][IsHead.self] {
        rooms.append(Room(head: index))
      } else if !rooms.isEmpty {
        rooms[rooms.count - 1].tiles.append(index)
      }
    }
  }

  private func frames(_ width: CGFloat, _ subviews: Subviews) -> (
    all: [Int: CGRect], height: CGFloat
  ) {
    let columns = max(1, min(across, Int((width + spacing) / (least + spacing))))
    let tile = (width - spacing * CGFloat(columns - 1)) / CGFloat(columns)
    func wide(_ count: Int) -> CGFloat { (tile + spacing) * CGFloat(count) - spacing }
    func share(_ room: Room) -> Int { min(max(1, room.tiles.count), columns) }
    func height(_ index: Int, _ width: CGFloat) -> CGFloat {
      subviews[index].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
    }

    var lines: [[Room]] = []
    var used = columns
    for room in rooms(subviews) {
      if used + share(room) > columns {
        lines.append([])
        used = 0
      }
      lines[lines.count - 1].append(room)
      used += share(room)
    }

    var all: [Int: CGRect] = [:]
    var y: CGFloat = 0
    for line in lines {
      let head = line.map { height($0.head, wide(share($0))) }.max() ?? 0
      var x: CGFloat = 0
      var end = y + head
      for room in line {
        all[room.head] = CGRect(x: x, y: y, width: wide(share(room)), height: head)
        var top = y + head
        for first in stride(from: 0, to: room.tiles.count, by: columns) {
          let row = room.tiles[first..<min(first + columns, room.tiles.count)]
          // Rooms that share a line have one row each, and all of its tiles are of one height.
          let beside = line.count > 1 ? line.flatMap(\.tiles) : Array(row)
          let high = beside.map { height($0, tile) }.max() ?? 0
          for (column, index) in row.enumerated() {
            all[index] = CGRect(
              x: x + (tile + spacing) * CGFloat(column), y: top, width: tile, height: high)
          }
          top += high + spacing
        }
        end = max(end, top - (room.tiles.isEmpty ? 0 : spacing))
        x += wide(share(room)) + spacing
      }
      y = end
    }
    return (all, y)
  }

  public func sizeThatFits(
    proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) -> CGSize {
    let width = proposal.width ?? 0
    return CGSize(width: width, height: frames(width, subviews).height)
  }

  public func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (index, frame) in frames(bounds.width, subviews).all {
      subviews[index].place(
        at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
        proposal: ProposedViewSize(frame.size))
    }
  }
}

extension View {
  /// The name of a room in a `RoomGrid`: the tiles after it are in that room.
  public func headOfRoom() -> some View { layoutValue(key: RoomGrid.IsHead.self, value: true) }
}

/// What belongs to one tile, on its own ground under it. There it hides no more of the page than it has to: it stands
/// above the tile where there is no room below, and never leaves the page.
public struct UnderTile<Content: View>: View {
  private let tile: CGRect
  private let close: () -> Void
  private let content: Content

  /// `close` is for Escape and a click beside it.
  public init(_ tile: CGRect, close: @escaping () -> Void, @ViewBuilder content: () -> Content) {
    self.tile = tile
    self.close = close
    self.content = content()
  }

  public var body: some View {
    ZStack {
      Button("Close", action: close).keyboardShortcut(.cancelAction).buttonStyle(.plain)
        .opacity(0).accessibilityHidden(true)
      Color.clear.contentShape(.rect).onTapGesture(perform: close).accessibilityHidden(true)
      TilePlace(tile: tile) {
        content.frame(width: Size.House.held - 2 * Self.edge).padding(Self.edge)
          .lifted(.pop, in: .rect(cornerRadius: Corner.held))
          .contentShape(.rect(cornerRadius: Corner.held)).onTapGesture {}
          .accessibilityElement(children: .contain).accessibilityAddTraits(.isModal)
      }
    }
  }

  private static var edge: CGFloat { Compat.grown(18) }
}

struct TilePlace: Layout {
  let tile: CGRect

  static func corner(of size: CGSize, under tile: CGRect, in page: CGRect) -> CGPoint {
    let room = page.insetBy(dx: Space.s, dy: Space.s)
    let (below, above) = (tile.maxY + Space.s, tile.minY - Space.s - size.height)
    let y =
      below + size.height <= room.maxY
      ? below : above >= room.minY ? above : room.maxY - size.height
    let x = min(room.maxX - size.width, tile.midX - size.width / 2)
    return CGPoint(x: max(room.minX, x), y: max(room.minY, y))
  }

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    proposal.replacingUnspecifiedDimensions()
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    let tile = tile.offsetBy(dx: bounds.minX, dy: bounds.minY)
    for view in subviews {
      view.place(
        at: Self.corner(of: view.sizeThatFits(.unspecified), under: tile, in: bounds),
        proposal: .unspecified)
    }
  }
}

/// The ground of a thing at home: raised on its page, pale inside a card.
public enum HouseGround: Sendable { case page, card }

extension View {
  @ViewBuilder public func houseGround(_ ground: HouseGround) -> some View {
    switch ground {
    case .page: self.ground(.card)
    case .card: background(Tint.fillSoft, in: .rect(cornerRadius: Corner.menu))
    }
  }
}

/// How much, from nothing to all of it: one tall bar that is dark as far as it goes. The finger moves it from anywhere
/// on it, and what it says goes out when the finger leaves.
public struct LevelBar: View {
  private enum Caption {
    case foot(zero: String)
    case volume
  }

  private let level: Int
  private let name: Text
  private let caption: Caption
  private let id: String
  private let pick: (Int) -> Void
  /// Where the finger is. It ends with the touch, also when the system takes that away: then nothing was picked.
  @GestureState private var moved: Int?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  /// `level` is a percentage, and `zero` the word for none of it.
  public init(
    _ level: Int, name: Text, zero: String = "Off", id: String, pick: @escaping (Int) -> Void
  ) {
    self.level = level
    self.name = name
    self.caption = .foot(zero: zero)
    self.id = id
    self.pick = pick
  }

  /// A speaker can be playing at zero percent. Keep the number clear of the moving handle.
  public init(volume: Int, id: String, pick: @escaping (Int) -> Void) {
    self.level = volume
    self.name = Text("Volume")
    self.caption = .volume
    self.id = id
    self.pick = pick
  }

  public var body: some View {
    let shown = min(100, max(0, moved ?? level))
    switch caption {
    case .foot(let zero):
      bar(shown, value: shown == 0 ? Text(verbatim: zero) : Text("\(shown) percent"))
    case .volume:
      VStack(spacing: Space.s) {
        Sentence(line: 0, alignment: .center) {
          name.font(Letters.note.medium).foregroundStyle(Tint.text2)
          Text(verbatim: Percent.words(shown)).font(Letters.heading).monospacedDigit()
            .foregroundStyle(Tint.ink)
        }
        .accessibilityHidden(true)
        bar(shown, value: Text("\(shown) percent"))
      }
    }
  }

  private func bar(_ shown: Int, value: Text) -> some View {
    let size = Size.House.level
    let filled = size.height * CGFloat(shown) / 100
    return Rectangle().fill(Tint.fill)
      .overlay(alignment: .bottom) { Rectangle().fill(Tint.ink).frame(height: filled) }
      .overlay(alignment: .bottom) {
        switch caption {
        case .foot(let zero):
          Text(verbatim: shown == 0 ? zero : Percent.words(shown)).font(Letters.heading)
            .monospacedDigit()
            .dynamicTypeSize(...DynamicTypeSize.accessibility1)
            .foregroundStyle(filled > Self.foot ? Tint.onInk : Tint.ink)
            .padding(.bottom, filled > Self.foot ? Space.l : filled + Space.l)
        case .volume:
          Capsule().fill(Tint.ink)
            .overlay { Capsule().strokeBorder(Tint.onInk, lineWidth: Space.hair) }
            .frame(width: size.width / 3, height: Space.ten)
            .position(x: size.width / 2, y: handleY(for: shown))
            .allowsHitTesting(false)
        }
      }
      .frame(width: size.width, height: size.height)
      .clipShape(.rect(cornerRadius: Self.corner))
      .contentShape(.rect(cornerRadius: Self.corner))
      .animation(Motion.unless(reduceMotion || moved != nil), value: shown)
      .highPriorityGesture(
        DragGesture(minimumDistance: 0)
          .updating($moved) { touch, moved, _ in moved = pickedLevel(at: touch.location.y) }
          .onEnded { pick(pickedLevel(at: $0.location.y)) }
      )
      .sensoryFeedback(.selection, trigger: shown) { $1 == 0 || $1 == 100 }
      .goesUpAndDown(name, value, at: shown, pick: pick)
      .accessibilityIdentifier(id)
  }

  /// A speaker's handle stays inside the bar. Touches follow the same path as its centre.
  private var track: (top: CGFloat, height: CGFloat) {
    let height = Size.House.level.height
    switch caption {
    case .foot: return (0, height)
    case .volume: return (Space.m, height - 2 * Space.m)
    }
  }

  func handleY(for level: Int) -> CGFloat {
    let (top, height) = track
    return top + height * CGFloat(100 - level) / 100
  }

  func pickedLevel(at y: CGFloat) -> Int {
    let (top, height) = track
    let fraction = min(1, max(0, (y - top) / height))
    return Int((100 * (1 - fraction)).rounded())
  }

  /// So much has to be dark before the number stands on it.
  private static var foot: CGFloat { Compat.grown(60) }
  private static var corner: CGFloat { Compat.grown(Compat.isPhone ? 38 : 28) }
}

/// Lights to pick from, in one row.
public struct LightRow: View {
  private let lights: [LampLight]
  private let picked: LampLight?
  private let pick: (LampLight) -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ lights: [LampLight], picked: LampLight?, pick: @escaping (LampLight) -> Void) {
    self.lights = lights
    self.picked = picked
    self.pick = pick
  }

  public var body: some View {
    HStack(spacing: 0) {
      ForEach(lights, id: \.self) { light in
        Button {
          pick(light)
        } label: {
          Circle().fill(light.colour)
            .overlay { Circle().strokeBorder(Tint.hairline, lineWidth: Size.line) }
            .frame(width: Size.House.swatch, height: Size.House.swatch)
            .padding(Self.gap)
            .overlay {
              if light == picked {
                Circle().inset(by: Self.ring / 2 - Self.ring).stroke(Tint.ink, lineWidth: Self.ring)
              }
            }
            .frame(width: Self.cell, height: max(Self.cell, Size.target)).contentShape(.rect)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(light.name)
        .accessibilityAddTraits(light == picked ? .isSelected : [])
        .accessibilityIdentifier("light.\(light.name)")
      }
    }
  }

  private static let ring: CGFloat = 2
  private static var gap: CGFloat { Compat.grown(3) }
  /// A circle with the space to the next one: together they are what a finger hits.
  private static var cell: CGFloat { Size.House.swatch + Compat.grown(Compat.isPhone ? 12 : 8) }
}

/// The number that is set, between less and more.
public struct NumberSteps: View {
  private let number: String
  private let name: Text
  private let id: String
  private let step: (Int) -> Void

  /// `step` gets -1 or 1.
  public init(_ number: String, name: Text, id: String, step: @escaping (Int) -> Void) {
    self.number = number
    self.name = name
    self.id = id
    self.step = step
  }

  public var body: some View {
    HStack(spacing: Self.gap) {
      button("Less", "minus", -1)
      Text(verbatim: number).font(Letters.degrees).tracking(Tracking.title)
        .lineLimit(1).minimumScaleFactor(Fade.shrink)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .contentTransition(.numericText())
        .frame(minWidth: Self.width)
        .accessibilityHidden(true)
      button("More", "plus", 1)
    }
    .foregroundStyle(Tint.ink)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(name)
    .accessibilityValue(Text(verbatim: number))
    .accessibilityAdjustableAction { direction in
      switch direction {
      case .increment: step(1)
      case .decrement: step(-1)
      @unknown default: break
      }
    }
    .accessibilityIdentifier(id)
  }

  private func button(_ name: LocalizedStringKey, _ symbol: String, _ by: Int) -> some View {
    Button {
      step(by)
    } label: {
      Image(systemName: symbol).font(Letters.heading)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(width: Size.House.step, height: Size.House.step)
        .background(Tint.fill, in: .circle)
        .accessibilityLabel(name)
    }
    .buttonStyle(RowStyle())
    .buttonRepeatBehavior(.enabled)
  }

  private static var gap: CGFloat { Compat.grown(Compat.isPhone ? 20 : 10) }
  private static var width: CGFloat { Compat.grown(Compat.isPhone ? 132 : 96) }
}

/// What stands where the owner would write, and leads there.
public struct FieldButton: View {
  private let words: String
  private let id: String
  private let action: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  public init(_ words: String, id: String, action: @escaping () -> Void) {
    self.words = words
    self.id = id
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      Text(verbatim: words).font(Letters.message).foregroundStyle(Tint.text2).nameLines()
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Corner.menu)
        .frame(minHeight: textSize.isAccessibilitySize ? Size.fieldLargest : Size.field)
        .contentShape(.capsule)
        .floating(.field)
    }
    .buttonStyle(RowStyle())
    .accessibilityIdentifier(id)
  }
}

/// The camera in a window of the page, with the four corners in which it looks for a code.
public struct CodeWindow<Camera: View>: View {
  private let camera: Camera

  public init(@ViewBuilder camera: () -> Camera) { self.camera = camera() }

  public var body: some View {
    ZStack {
      Tint.camera
      camera
      RoundedRectangle(cornerRadius: Self.inner, style: .continuous)
        .stroke(Tint.onCamera, style: StrokeStyle(lineWidth: Self.stroke, lineCap: .round))
        .frame(width: Self.look.width, height: Self.look.height)
        .mask {
          ZStack {
            Color.black
            Rectangle().frame(width: Self.look.width - 2 * Self.arm).blendMode(.destinationOut)
            Rectangle().frame(height: Self.look.height - 2 * Self.arm).blendMode(.destinationOut)
          }
          .compositingGroup()
        }
        .accessibilityHidden(true)
    }
    .frame(maxWidth: .infinity).frame(height: Self.height)
    .clipShape(.rect(cornerRadius: Self.corner))
  }

  private static var height: CGFloat { 300 }
  private static var corner: CGFloat { 30 }
  private static var inner: CGFloat { 14 }
  private static var stroke: CGFloat { 3 }
  private static var arm: CGFloat { 34 }
  private static var look: CGSize { CGSize(width: 200, height: 160) }
}

/// Where a code is typed: never a field of a talk.
public struct CodeField: View {
  @Binding private var text: String
  private let prompt: LocalizedStringKey
  private let id: String
  private let submit: () -> Void

  public init(
    _ prompt: LocalizedStringKey, text: Binding<String>, id: String, submit: @escaping () -> Void
  ) {
    self.prompt = prompt
    _text = text
    self.id = id
    self.submit = submit
  }

  public var body: some View {
    TextField(prompt, text: $text).textFieldStyle(.plain).font(Letters.address)
      .plainEntry().numberEntry().onSubmit(submit)
      .multilineTextAlignment(.center)
      .padding(.horizontal, Space.card)
      .frame(maxWidth: .infinity, minHeight: Size.pillLarge)
      .background(Tint.fillSoft, in: .rect(cornerRadius: Corner.panel))
      .accessibilityIdentifier(id)
  }
}

/// Steps to do elsewhere, one below the other with their numbers.
public struct NumberedSteps: View {
  private let steps: [String]

  public init(_ steps: [String]) { self.steps = steps }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
          Text(verbatim: "\(index + 1).").monospacedDigit().foregroundStyle(Tint.text2)
          Text(verbatim: step).foregroundStyle(Tint.ink)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .font(Letters.message).multilineTextAlignment(.leading)
    .fixedSize(horizontal: false, vertical: true)
  }
}
