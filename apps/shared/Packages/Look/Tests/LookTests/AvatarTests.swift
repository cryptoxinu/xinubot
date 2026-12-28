import CoreGraphics
import Foundation
import SwiftUI
import Testing

@testable import Look

@Suite struct AvatarTests {
  /// A black picture has no light eyes. Its frame follows the very same pose as the ordinary face. The body of one that
  /// is asleep is pale, as `DESIGN.md` says, so what counts as its frame is measured by its own body.
  @MainActor @Test(arguments: AvatarState.allCases)
  func thePictureFillsOnlyTheFrame(_ state: AvatarState) throws {
    let face = BotFace(
      slug: "mara", name: "Mara", shape: .egg, colour: .teal,
      picture: String(repeating: "a", count: 64))
    let black = try #require(ImageRenderer(content: Color.black.frame(width: 80, height: 40)).whole)
    let pose = Pose.at(state, step: face.shape.step, time: 0.12)
    func pixels(_ picture: Image?) throws -> [UInt8] {
      let figure = AvatarFigure(
        look: face, isAsleep: state == .asleep, pose: pose, picture: picture)
      let content = figure.frame(width: 100, height: 100).environment(\.colorScheme, .light)
      let rendered = try #require(ImageRenderer(content: content).whole)
      let bytes = try #require(rendered.dataProvider?.data)
      return Array(bytes as Data)
    }
    let actual = try pixels(Image(decorative: black, scale: 1))
    let fallback = try pixels(nil)
    let centre = (50 * 100 + 50) * 4
    try #require(actual.count == 100 * 100 * 4 && fallback.count == actual.count)
    #expect(actual[3] == 0 && actual[centre + 3] == 255)
    let body = Int(fallback[centre + 3])
    let wanted = state == .asleep ? (Tint.Part.asleep.light * 255).rounded() : 255
    #expect(abs(body - Int(wanted)) <= 1 && fallback != actual)
    var differs = 0
    var light = 0
    for pixel in stride(from: 0, to: actual.count, by: 4) {
      if (actual[pixel + 3] > 127) != (Int(fallback[pixel + 3]) > body / 2) { differs += 1 }
      if actual[pixel] > 8 || actual[pixel + 1] > 8 || actual[pixel + 2] > 8 { light += 1 }
    }
    #expect(differs < 100)
    #expect(light == 0)
    if state != .idle { #expect(state.word != nil) }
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
