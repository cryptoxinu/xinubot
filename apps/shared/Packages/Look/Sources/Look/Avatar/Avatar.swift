import SwiftUI

/// A bot in the pose of what it does. VoiceOver hears the state as a word from
/// the row or the header around it.
public struct Avatar: View {
  public typealias Preview = (digest: String, image: Image)

  private let look: BotFace
  private let preview: Image?
  private let state: AvatarState
  private let isHead: Bool
  private let base: CGFloat
  private let missing: Binding<Bool>?
  @Environment(\.avatarPictures) private var pictures
  @State private var loaded: Preview?
  @ScaledMetric private var grown: CGFloat
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.avatarsHoldStill) private var holdStill
  @Environment(\.scenePhase) private var phase
  @State private var isSeen = false
  @State private var savesPower = ProcessInfo.processInfo.isLowPowerModeEnabled

  /// The size below which a bot that only breathes holds still.
  private static let breathes: CGFloat = 72
  /// The small copy of a picture has 256 pixels a side: enough up to here on a screen with three pixels a point.
  private static let small: CGFloat = 85
  /// It grows with the text, and no further than this.
  private static let mostGrowth: CGFloat = 1.5

  /// `isHead` is for the header of a chat, where the one bot on the screen may breathe at any size.
  public init(
    _ look: BotFace, state: AvatarState = .idle, size: CGFloat = Size.Avatar.row,
    isHead: Bool = false, pictureMissing: Binding<Bool>? = nil, preview: Preview? = nil
  ) {
    self.look = look
    self.preview = preview?.digest == look.picture ? preview?.image : nil
    self.state = state
    self.isHead = isHead
    missing = pictureMissing
    base = size
    _grown = ScaledMetric(wrappedValue: size, relativeTo: .body)
  }

  /// A verified draft is ready in the first frame, even if the same digest failed to load earlier.
  var pictureToLoad: String? {
    guard preview == nil else { return nil }
    return side <= Self.small ? look.smallest : look.picture
  }

  public var body: some View {
    let holds = holdStill || reduceMotion
    let moves =
      (state.movesEverywhere || ((isHead || base >= Self.breathes) && state != .asleep))
      && isSeen && phase != .background && !holds && !savesPower
    let picture = preview ?? (isStanding ? loaded?.image : nil)
    MovingFigure(look: look, picture: picture, state: state, moves: moves, holds: holds)
      .frame(width: side, height: side)
      .accessibilityHidden(true)
      .task(id: Request(digest: pictureToLoad, live: pictures?.isLive == true)) {
        missing?.wrappedValue = false
        guard let digest = pictureToLoad else {
          loaded = nil
          return
        }
        guard loaded?.digest != digest else { return }
        // The other size of the same picture stays until this one is there.
        if !isStanding { loaded = nil }
        var image = await pictures?.load(digest)
        if image == nil, let whole = look.picture, whole != digest, !Task.isCancelled {
          image = await pictures?.load(whole)
        }
        guard !Task.isCancelled else { return }
        loaded = image.map { (digest, $0) }
        missing?.wrappedValue = image == nil
      }
      .onAppear { isSeen = true }
      .onDisappear { isSeen = false }
      .onReceive(
        NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)
          .receive(on: RunLoop.main)
      ) { _ in savesPower = ProcessInfo.processInfo.isLowPowerModeEnabled }
  }

  private var isStanding: Bool {
    guard let loaded, look.picture != nil else { return false }
    return loaded.digest == look.picture || loaded.digest == look.small
  }

  private var side: CGFloat { min(grown, base * Self.mostGrowth) }

  private struct Request: Equatable {
    let digest: String?
    let live: Bool
  }
}

/// Only the open workspace knows how to read its own pictures. A missing one is tried again on reconnect.
public struct AvatarPictures: Sendable {
  let isLive: Bool
  let load: @Sendable (String) async -> Image?

  public init(isLive: Bool, load: @escaping @Sendable (String) async -> Image?) {
    self.isLive = isLive
    self.load = load
  }
}

extension EnvironmentValues {
  @Entry public var avatarPictures: AvatarPictures?
  /// For pictures, widgets and tests: every avatar keeps the still pose of its state.
  @Entry public var avatarsHoldStill = false
}

/// Where an avatar stands in its state, and between two of them.
struct Stance {
  var began = Date.distantPast
  private(set) var isChanging = false
  /// The movement of `done` is over.
  private var isFinished = false
  private var before: Pose?

  /// A change of pose takes as long as `Motion.move`.
  static let change = 0.2

  func goesOn(_ state: AvatarState, moves: Bool) -> Bool {
    moves && !(state == .done && isFinished)
  }

  /// One that `holds` still, because less movement was asked for, stands in its new pose at once. One that saves power
  /// or is small does not move by itself, and still goes from pose to pose.
  mutating func turns(
    from old: AvatarState, at now: Date, step: Double?, moves: Bool, holds: Bool
  ) {
    before = holds ? nil : pose(old, at: now, step: step, moves: moves).settled(step: step)
    began = now
    (isChanging, isFinished) = (!holds, false)
  }

  mutating func starts() { isFinished = false }
  mutating func ends() { (isChanging, isFinished) = (false, true) }

  func pose(_ state: AvatarState, at date: Date, step: Double?, moves: Bool) -> Pose {
    let time = date.timeIntervalSince(began)
    let next = goesOn(state, moves: moves) ? Pose.at(state, step: step, time: time) : .still(state)
    return before.map { $0.towards(next, time / Self.change) } ?? next
  }
}

/// One clock for all parts of one avatar.
private struct MovingFigure: View {
  let look: BotFace
  let picture: Image?
  let state: AvatarState
  let moves: Bool
  let holds: Bool
  @State private var stance = Stance()

  /// The ring around a picture has four like quarters, so every bot with a picture turns by one of them.
  private var step: Double? { picture == nil ? look.shape.step : 90 }

  /// After this the movement of a finished run is over, and the clock can stop.
  private static let finished = 0.7
  /// Breathing is slow, so half of the frames show the same.
  private static let calmly = 1.0 / 30

  private var isCalm: Bool { [.idle, .waiting].contains(state) && !stance.isChanging }

  var body: some View {
    TimelineView(
      .animation(
        minimumInterval: isCalm ? Self.calmly : nil,
        paused: !stance.goesOn(state, moves: moves) && !stance.isChanging)
    ) { context in
      AvatarFigure(
        look: look, isAsleep: state == .asleep,
        pose: stance.pose(state, at: context.date, step: step, moves: moves),
        picture: picture)
    }
    .onChange(of: state) { old, _ in
      stance.turns(from: old, at: Date(), step: step, moves: moves, holds: holds)
    }
    .onAppear { if moves { stance.began = Date() } }
    .onChange(of: moves) { _, moves in if moves, !stance.isChanging { stance.began = Date() } }
    .task(id: "\(state) \(moves)") {
      stance.starts()
      try? await Task.sleep(for: .seconds(Self.finished))
      guard !Task.isCancelled else { return }
      stance.ends()
    }
  }
}

/// The drawing itself, in one pose. A widget and a notification use it as it is.
public struct AvatarFigure: View {
  private let look: BotFace
  private let isAsleep: Bool
  private let pose: Pose
  private let picture: Image?
  /// Grey alone would not tell a picture that has no colours from one of a bot that is awake.
  private static let asleep = 0.55
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  public init(look: BotFace, isAsleep: Bool = false, pose: Pose, picture: Image? = nil) {
    self.look = look
    self.isAsleep = isAsleep
    self.pose = pose
    self.picture = picture
  }

  public init(_ look: BotFace, state: AvatarState, picture: Image? = nil) {
    self.init(look: look, isAsleep: state == .asleep, pose: .still(state), picture: picture)
  }

  public var body: some View {
    let shape = look.shape
    GeometryReader { place in
      let unit = min(place.size.width, place.size.height) / AvatarShape.box
      ZStack {
        if let picture {
          // Only the ring turns. A face stays upright.
          let disc = PictureDisc(pose: pose)
          let side = PictureDisc.radius(pose) * 2 * unit
          picture.resizable().scaledToFill()
            .frame(width: side, height: side)
            .frame(width: place.size.width, height: place.size.height)
            .grayscale(isAsleep ? 1 : 0)
            .clipShape(disc)
            .overlay { disc.stroke(Tint.hairline, lineWidth: 1) }
            .opacity(isAsleep ? Self.asleep : 1)
            .scaleEffect(pose.growth)
          PictureRing(pose: pose)
            .fill(contrast == .increased ? Tint.ink : look.colour.body)
            .scaleEffect(pose.growth)
        } else {
          BodyShape(shape: shape)
            .fill(isAsleep ? Tint.asleep : look.colour.body)
            .scaleEffect(pose.growth)
            .rotationEffect(.degrees(pose.turn))
          Eyes(shape: shape, stretch: pose.eyeHeight, lid: pose.lid)
            .fill(isAsleep ? Tint.eye : look.colour.eyes(scheme, contrast))
            .offset(
              x: pose.eyeX * unit * shape.eyeScale, y: pose.eyeY * unit * shape.eyeScale)
        }
      }
      .scaleEffect(x: pose.width, y: pose.height)
      .offset(y: pose.lift * unit)
    }
  }
}

private struct BodyShape: Shape {
  let shape: AvatarShape

  func path(in rect: CGRect) -> Path {
    shape.path.applying(
      CGAffineTransform(
        scaleX: rect.width / AvatarShape.box, y: rect.height / AvatarShape.box))
  }
}

/// The owner's picture stands in a circle, and makes room for the ring that says what the bot does.
private struct PictureDisc: Shape {
  let pose: Pose

  /// Of the ring with the room inside it. All lengths are in the box of 100.
  static let outer: CGFloat = 45
  private static let room: CGFloat = 10

  static func radius(_ pose: Pose) -> CGFloat { outer - room * pose.ring }

  func path(in rect: CGRect) -> Path {
    let disc = Path(circle: Self.radius(pose))
    return (pose.dot > 0 ? disc.subtracting(PictureRing.dot(pose, wider: PictureRing.space)) : disc)
      .applying(.box(rect))
  }
}

/// Whole when the bot has something for the owner, in four pieces while it works or waits.
private struct PictureRing: Shape {
  let pose: Pose

  private static let width: CGFloat = 6
  static let space: CGFloat = 3

  /// Up and to the right, where a phone puts what is new.
  static func dot(_ pose: Pose, wider: CGFloat = 0) -> Path {
    let away = (PictureDisc.outer - width / 2) / 2.squareRoot()
    return Path(circle: 10 * pose.dot + wider, at: CGPoint(x: 50 + away, y: 50 - away))
  }

  func path(in rect: CGRect) -> Path {
    guard pose.ring > 0 else { return Path() }
    let line = Self.width * pose.ring
    var arcs = Path()
    for quarter in 0..<4 {
      let start = Double(quarter) * 90 + pose.turn + pose.gap / 2
      let from = Angle.degrees(start)
      arcs.move(
        to: CGPoint(
          x: 50 + (PictureDisc.outer - line / 2) * cos(from.radians),
          y: 50 + (PictureDisc.outer - line / 2) * sin(from.radians)))
      arcs.addArc(
        center: CGPoint(x: 50, y: 50), radius: PictureDisc.outer - line / 2, startAngle: from,
        endAngle: .degrees(start + 90 - pose.gap), clockwise: false)
    }
    var path = arcs.strokedPath(StrokeStyle(lineWidth: line, lineCap: .round))
    if pose.dot > 0 {
      path = path.subtracting(Self.dot(pose, wider: Self.space)).union(Self.dot(pose))
    }
    return path.applying(.box(rect))
  }
}

extension Path {
  fileprivate init(circle radius: CGFloat, at centre: CGPoint = CGPoint(x: 50, y: 50)) {
    self.init(
      ellipseIn: CGRect(
        x: centre.x - radius, y: centre.y - radius, width: 2 * radius, height: 2 * radius))
  }
}

extension CGAffineTransform {
  /// From the box of 100 into the place where it is drawn.
  fileprivate static func box(_ rect: CGRect) -> CGAffineTransform {
    CGAffineTransform(scaleX: rect.width / AvatarShape.box, y: rect.height / AvatarShape.box)
  }
}

/// Two leaning pills. Only their height changes when a bot blinks, smiles or sleeps.
struct Eyes: Shape {
  let shape: AvatarShape
  /// The height of the pair, and how far each eye is open along its own slant.
  var stretch = 1.0
  var lid = 1.0

  static let size = CGSize(width: 9, height: 21)
  static let apart: CGFloat = 9.5
  private static let lean = Angle.degrees(10)

  func path(in rect: CGRect) -> Path {
    let (size, scale) = (Self.size, shape.eyeScale)
    var path = Path()
    for side in [-1, 1] as [CGFloat] {
      let pill = Path(
        roundedRect: CGRect(
          x: -size.width / 2, y: -size.height / 2, width: size.width, height: size.height),
        cornerRadius: size.width / 2, style: .circular)
      path.addPath(
        pill,
        transform: CGAffineTransform(scaleX: 1, y: lid)
          .concatenating(CGAffineTransform(rotationAngle: Self.lean.radians))
          .concatenating(CGAffineTransform(scaleX: scale, y: scale * stretch))
          .concatenating(
            CGAffineTransform(
              translationX: shape.eyes.x + side * Self.apart * scale, y: shape.eyes.y)))
    }
    return path.applying(
      CGAffineTransform(
        scaleX: rect.width / AvatarShape.box, y: rect.height / AvatarShape.box))
  }
}
