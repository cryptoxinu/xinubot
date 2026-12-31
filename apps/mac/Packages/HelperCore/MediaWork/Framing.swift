import CoreGraphics
import Foundation
import Vision

/// What a picture of a bot shows, found on this Mac and with no network. The boxes are in pixels, from the upper left.
public struct Seen: Equatable, Sendable {
  /// From the brow to the chin, as the system finds them.
  public var faces: [CGRect] = []
  /// Where somebody looks first when there is no face.
  public var thing: CGRect?
  public init(faces: [CGRect] = [], thing: CGRect? = nil) {
    self.faces = faces
    self.thing = thing
  }
}

public enum FrameLimits {
  /// Of the head of a bot's page, at three pixels a point.
  public static let side = 828
  /// Of every smaller place: up to 85 points.
  public static let smallSide = 256
  /// How many times as wide as a face its circle is, so that the hair and the shoulders are in it.
  static let round = 2.2
  /// A face this far below the largest one stands behind it by chance.
  static let isBeside = 0.5
  /// Of the short side of the picture. A smaller face is one of a crowd or of a landscape.
  static let leastFace = 0.04
  /// Of the short side. Less of a picture would be a blur.
  static let leastSide = 0.35
}

public func seen(in image: CGImage) throws -> Seen {
  let faces = VNDetectFaceRectanglesRequest()
  let first = VNGenerateAttentionBasedSaliencyImageRequest()
  let handler = VNImageRequestHandler(cgImage: image)
  try handler.perform([faces])
  let size = CGSize(width: image.width, height: image.height)
  func inPixels(_ box: CGRect) -> CGRect {
    CGRect(
      x: box.minX * size.width, y: (1 - box.maxY) * size.height,
      width: box.width * size.width, height: box.height * size.height)
  }
  let found = (faces.results ?? []).map { inPixels($0.boundingBox) }
  if !found.isEmpty { return Seen(faces: found) }
  try handler.perform([first])
  let things = first.results?.first?.salientObjects ?? []
  guard let box = things.map(\.boundingBox).reduce(nil, { $0?.union($1) ?? $1 }) else {
    return Seen()
  }
  return Seen(thing: inPixels(box))
}

/// The square whose circle shows what matters: the faces that stand together, or else the largest one, or else what is
/// seen first, or else the middle. It never leaves the picture.
public func square(for seen: Seen, in size: CGSize) -> CGRect {
  let short = min(size.width, size.height)
  func around(_ x: Double, _ y: Double, _ side: Double) -> CGRect {
    let side = min(max(side, short * FrameLimits.leastSide), short).rounded(.down)
    return CGRect(
      x: min(max(x - side / 2, 0), size.width - side).rounded(.down),
      y: min(max(y - side / 2, 0), size.height - side).rounded(.down),
      width: side, height: side)
  }
  let faces = seen.faces.filter { $0.height >= short * FrameLimits.leastFace }
  if let largest = faces.max(by: { $0.height < $1.height }) {
    // The box ends at the brow, so the middle of a head is a little above that of its box.
    let lift = largest.height * 0.1
    let together = faces.filter { $0.height >= largest.height * FrameLimits.isBeside }
      .reduce(largest) { $0.union($1) }
    let side = max(
      largest.height * FrameLimits.round, hypot(together.width, together.height) * 1.2)
    return side <= short
      ? around(together.midX, together.midY - lift, side)
      : around(largest.midX, largest.midY - lift, largest.height * FrameLimits.round)
  }
  if let thing = seen.thing {
    return around(thing.midX, thing.midY, max(thing.width, thing.height) * 1.15)
  }
  return around(size.width / 2, size.height / 2, short)
}

/// This part of it, no larger than `side` and never enlarged.
public func cut(_ image: CGImage, to part: CGRect, side: Int) throws -> CGImage {
  guard let piece = image.cropping(to: part) else {
    throw MediaFault(.invalidFile, "this is no picture that this Mac can read")
  }
  let side = min(side, piece.width)
  let context = try canvas(side, side)
  context.interpolationQuality = .high
  context.draw(piece, in: CGRect(x: 0, y: 0, width: side, height: side))
  return try made(context)
}
