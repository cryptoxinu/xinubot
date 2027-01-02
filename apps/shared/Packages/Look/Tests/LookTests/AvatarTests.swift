import CoreGraphics
import Foundation
import SwiftUI
import Testing

@testable import Look

@Suite struct AvatarTests {
  private static let teal = BotFace(
    slug: "mara", name: "Mara", shape: .tent, colour: .teal,
    picture: String(repeating: "a", count: 64))

  /// Red, green, blue and how solid it is, for each of the pixels.
  @MainActor private func pixels(_ state: AvatarState, _ side: Int, _ picture: Image?) throws
    -> [UInt8]
  {
    let figure = AvatarFigure(Self.teal, state: state, picture: picture)
      .frame(width: CGFloat(side), height: CGFloat(side))
    let bytes = try #require(ImageRenderer(content: figure).whole?.dataProvider?.data) as Data
    try #require(bytes.count == side * side * 4)
    return Array(bytes)
  }

  @MainActor private func black() throws -> Image {
    let drawn = ImageRenderer(content: Color.black.frame(width: 80, height: 40)).whole
    return Image(decorative: try #require(drawn), scale: 1)
  }

  /// The tent has a point at its top and none of a circle's sides. A black picture has no light eyes.
  @MainActor @Test func thePictureIsRoundWhateverTheShapeIs() throws {
    let bytes = try pixels(.idle, 100, black())
    func isSolid(_ x: Int, _ y: Int) -> Bool { bytes[(y * 100 + x) * 4 + 3] > 200 }
    for (x, y) in [(50, 50), (50, 8), (50, 91), (8, 50), (91, 50), (22, 22), (77, 22)] {
      #expect(isSolid(x, y), "\(x) \(y)")
    }
    for (x, y) in [(2, 2), (97, 2), (12, 12), (87, 12), (12, 87), (87, 87)] {
      #expect(!isSolid(x, y), "\(x) \(y)")
    }
    let light = stride(from: 0, to: bytes.count, by: 4).count { bytes[$0] > 90 }
    #expect(light == 0)
  }

  /// A picture has no eyes that say what the bot does, so the ring says it, also in a header.
  @MainActor @Test func everyStateOfAPictureCanBeToldFromTheOthers() throws {
    let picture = try black()
    let drawn = try AvatarState.allCases.map { ($0, try pixels($0, 28, picture)) }
    for (place, one) in drawn.enumerated() {
      for other in drawn.dropFirst(place + 1) {
        let differing = stride(from: 0, to: one.1.count, by: 4).count { pixel in
          (0..<4).contains { abs(Int(one.1[pixel + $0]) - Int(other.1[pixel + $0])) > 24 }
        }
        #expect(differing > 20, "\(one.0) and \(other.0): \(differing)")
      }
    }
  }

  /// The small copy is for small places. The drawn face has neither.
  @MainActor @Test func aSmallPlaceAsksForTheSmallCopy() {
    let (large, small) = (String(repeating: "a", count: 64), String(repeating: "b", count: 64))
    let face = BotFace(slug: "a", name: "A", picture: large, small: small)
    #expect(Avatar(face, size: 48).pictureToLoad == small)
    #expect(Avatar(face, size: 184).pictureToLoad == large)
    #expect(Avatar(BotFace(slug: "a", name: "A", picture: large)).pictureToLoad == large)
    #expect(Avatar(BotFace(slug: "a", name: "A", small: small)).pictureToLoad == nil)
  }

  @Test(arguments: AvatarShape.allCases) func aShapeFillsItsBoxAndHoldsItsEyes(shape: AvatarShape) {
    let bounds = shape.path.boundingRect
    #expect(bounds.width > 50 && bounds.height > 50)
    #expect(bounds.minX >= -6 && bounds.minY >= -6 && bounds.maxX <= 106 && bounds.maxY <= 106)
    for side in [-1, 1] as [CGFloat] {
      let eye = CGPoint(
        x: shape.eyes.x + side * Eyes.apart * shape.eyeScale, y: shape.eyes.y)
      #expect(shape.path.contains(eye))
    }
  }

  @Test(arguments: AvatarShape.allCases.filter { $0.step != nil })
  func aShapeLooksTheSameAfterItsStep(shape: AvatarShape) throws {
    let step = try #require(shape.step) * .pi / 180
    let turned = shape.path.applying(
      CGAffineTransform(translationX: -50, y: -50)
        .concatenating(CGAffineTransform(rotationAngle: step))
        .concatenating(CGAffineTransform(translationX: 50, y: 50)))
    var differing = 0
    for x in stride(from: 1.0, to: 100, by: 3) {
      for y in stride(from: 1.0, to: 100, by: 3) {
        let point = CGPoint(x: x, y: y)
        if shape.path.contains(point) != turned.contains(point) { differing += 1 }
      }
    }
    // Of 1089 points. Those on the outline may fall to either side, and the gem is a little taller than wide.
    #expect(differing < 40, "\(shape): \(differing)")
  }

  @Test func noColourIsNearTheMark() {
    for colour in AvatarColour.allCases {
      let shade = Shade(colour.rgb)
      #expect(shade.saturation < 0.05 || !(235...290).contains(shade.hue), "\(colour)")
      #expect(AvatarColour.nearest(to: colour.rgb) == colour)
    }
    #expect(AvatarColour.ink.rgb != AvatarColour.inkInTheDark)
  }

  @Test(arguments: [(0x5B3DF5, AvatarColour.sky), (0xFF0000, .tomato), (0x888888, .slate)])
  func aNumberBecomesTheNearestColour(rgb: Int, colour: AvatarColour) {
    #expect(AvatarColour.nearest(to: UInt32(rgb)) == colour)
  }

  @Test(arguments: AvatarState.allCases) func aStateStartsInItsStillPose(state: AvatarState) {
    for shape in [AvatarShape.egg, .hex] {
      #expect(Pose.at(state, step: shape.step, time: 0) == .still(state))
      let justAfter = Pose.at(state, step: shape.step, time: 0.001)
      #expect(abs(justAfter.turn - Pose.still(state).turn) < 0.2)
      #expect(abs(justAfter.lift - Pose.still(state).lift) < 0.2)
      #expect(
        Pose.at(state, step: shape.step, time: 12.34)
          == Pose.at(state, step: shape.step, time: 12.34))
    }
  }

  @Test func eachPoseMovesAsItShould() {
    let asleep = Pose.still(.asleep)
    for time in [0.4, 3, 900] { #expect(Pose.at(.asleep, step: 60, time: time) == asleep) }
    #expect(Pose.at(.done, step: nil, time: 0.12).width > 1.1)
    #expect(Pose.at(.done, step: nil, time: 5) == .still(.done))
    let hop = stride(from: 0, to: 2.4, by: 0.02).map { Pose.at(.needs, step: nil, time: $0).lift }
    #expect((hop.min() ?? 0) < -9.5)
    #expect(hop.max() == 0)
    // A gear moves on by whole steps, a body without a step rocks back.
    #expect(abs(Pose.at(.working, step: 60, time: 1.15).turn - 69) < 0.5)
    #expect(abs(Pose.at(.working, step: nil, time: 0.85).turn + 9) < 0.01)
  }

  @Test func aChangeOfPoseHasNoJump() {
    let before = Pose.at(.working, step: 90, time: 3).settled(step: 90)
    #expect(abs(before.turn) <= 45)
    let next = Pose.still(.done)
    #expect(before.towards(next, 0) == before)
    #expect(before.towards(next, 1) == next)
  }

  /// With Reduce Motion the new pose is there at once. A small avatar, or one that saves power, still goes to it.
  @Test(arguments: [true, false]) func whoWantsLessMovementSeesNoTurn(holds: Bool) {
    let start = Date(timeIntervalSinceReferenceDate: 0)
    var stance = Stance()
    stance.turns(from: .idle, at: start, step: 60, moves: false, holds: holds)
    func pose(_ time: Double) -> Pose {
      stance.pose(.working, at: start + time, step: 60, moves: false)
    }
    #expect((pose(0) == .still(.working)) == holds)
    #expect((pose(Stance.change / 4) == .still(.working)) == holds)
    #expect(stance.isChanging != holds)
    #expect(pose(Stance.change) == .still(.working))
  }
}

@Suite struct BotFaceTests {
  @Test func namesAreRead() {
    let look = BotFace(slug: "a", name: "A", shape: "egg", colour: "tomato")
    #expect(look.shape == .egg && look.colour == .tomato)
  }

  @Test func aNumberIsMappedAndNonsenseIsNot() {
    let standing = BotFace(slug: "a", name: "A")
    #expect(BotFace(slug: "a", name: "A", colour: "#1E8E5A").colour == .leaf)
    #expect(BotFace(slug: "a", name: "A", shape: "seal", colour: "violet") == standing)
  }

  @Test func aMissingLookStaysTheSame() {
    #expect(BotFace(slug: "poppy", name: "Poppy") == BotFace(slug: "poppy", name: "Poppy"))
    let looks = Set(
      ["ada", "bo", "cy", "di", "eli", "fay", "gus", "hal"].map {
        let look = BotFace(slug: $0, name: $0)
        return "\(look.shape) \(look.colour)"
      })
    #expect(looks.count > 5)
  }
}
