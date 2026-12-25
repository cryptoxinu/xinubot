import SwiftUI

/// A bot: one shape in one colour with two eyes, in the pose of what it does. VoiceOver hears the state as a word from
/// the row or the header around it.
public struct Avatar: View {
  private let look: BotFace
  private let state: AvatarState
  private let isHead: Bool
  private let base: CGFloat
  @ScaledMetric private var grown: CGFloat
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.avatarsHoldStill) private var holdStill
  @Environment(\.scenePhase) private var phase
  @State private var isSeen = false
  @State private var savesPower = ProcessInfo.processInfo.isLowPowerModeEnabled

  /// The size below which a bot that only breathes holds still.
  private static let breathes: CGFloat = 72
  /// It grows with the text, and no further than this.
  private static let mostGrowth: CGFloat = 1.5

  /// `isHead` is for the header of a chat, where the one bot on the screen may breathe at any size.
  public init(
    _ look: BotFace, state: AvatarState = .idle, size: CGFloat = Size.Avatar.row,
    isHead: Bool = false
  ) {
    self.look = look
    self.state = state
    self.isHead = isHead
    base = size
    _grown = ScaledMetric(wrappedValue: size, relativeTo: .body)
  }

  public var body: some View {
    let moves =
      (state.movesEverywhere || ((isHead || base >= Self.breathes) && state != .asleep))
      && isSeen && phase != .background && !holdStill && !reduceMotion && !savesPower
    MovingFigure(look: look, state: state, moves: moves)
      .frame(width: side, height: side)
      .accessibilityHidden(true)
      .onAppear { isSeen = true }
      .onDisappear { isSeen = false }
      .onReceive(
        NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange)
          .receive(on: RunLoop.main)
      ) { _ in savesPower = ProcessInfo.processInfo.isLowPowerModeEnabled }
  }

  private var side: CGFloat { min(grown, base * Self.mostGrowth) }
}

extension EnvironmentValues {
  /// For pictures, widgets and tests: every avatar keeps the still pose of its state.
  @Entry public var avatarsHoldStill = false
}

/// One clock for all parts of one avatar.
private struct MovingFigure: View {
  let look: BotFace
  let state: AvatarState
  let moves: Bool
  @State private var began = Date.distantPast
  @State private var before: Pose?
  @State private var isChanging = false
  /// The movement of `done` is over.
  @State private var isFinished = false

  /// A change of pose takes as long as `Motion.move`.
  private static let change = 0.2
  /// After this the movement of a finished run is over, and the clock can stop.
  private static let finished = 0.7
  /// Breathing is slow, so half of the frames show the same.
  private static let calmly = 1.0 / 30

  private func goesOn(_ state: AvatarState) -> Bool { moves && !(state == .done && isFinished) }

  private var isCalm: Bool { [.idle, .waiting].contains(state) && !isChanging }

  var body: some View {
    TimelineView(
      .animation(minimumInterval: isCalm ? Self.calmly : nil, paused: !goesOn(state) && !isChanging)
    ) { context in
      AvatarFigure(look: look, isAsleep: state == .asleep, pose: pose(at: context.date))
    }
    .onChange(of: state) { old, new in
      let now = Date()
      before = pose(old, at: now).settled(step: look.shape.step)
      began = now
      (isChanging, isFinished) = (true, false)
    }
    .onAppear { if moves { began = Date() } }
    .onChange(of: moves) { _, moves in if moves, !isChanging { began = Date() } }
    .task(id: "\(state) \(moves)") {
      isFinished = false
      try? await Task.sleep(for: .seconds(Self.finished))
      guard !Task.isCancelled else { return }
      (isChanging, isFinished) = (false, true)
    }
  }

  private func pose(at date: Date) -> Pose {
    let next = pose(state, at: date)
    guard let before else { return next }
    return before.towards(next, date.timeIntervalSince(began) / Self.change)
  }

  private func pose(_ state: AvatarState, at date: Date) -> Pose {
    goesOn(state)
      ? .at(state, step: look.shape.step, time: date.timeIntervalSince(began)) : .still(state)
  }
}

/// The drawing itself, in one pose. A widget and a notification use it as it is.
public struct AvatarFigure: View {
  private let look: BotFace
  private let isAsleep: Bool
  private let pose: Pose
  @Environment(\.colorScheme) private var scheme
  @Environment(\.colorSchemeContrast) private var contrast

  public init(look: BotFace, isAsleep: Bool = false, pose: Pose) {
    self.look = look
    self.isAsleep = isAsleep
    self.pose = pose
  }

  public init(_ look: BotFace, state: AvatarState) {
    self.init(look: look, isAsleep: state == .asleep, pose: .still(state))
  }

  public var body: some View {
    let shape = look.shape
    GeometryReader { place in
      let unit = min(place.size.width, place.size.height) / AvatarShape.box
      ZStack {
        BodyShape(shape: shape)
          .fill(isAsleep ? Tint.asleep : look.colour.body)
          .scaleEffect(pose.growth)
          .rotationEffect(.degrees(pose.turn))
        Eyes(shape: shape, stretch: pose.eyeHeight, lid: pose.lid)
          .fill(isAsleep ? Tint.eye : look.colour.eyes(scheme, contrast))
          .offset(
            x: pose.eyeX * unit * shape.eyeScale, y: pose.eyeY * unit * shape.eyeScale)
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
