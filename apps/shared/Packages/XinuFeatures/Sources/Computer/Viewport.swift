import CoreGraphics
import XinuCompat
import XinuProtocol

/// Which part of a picture is shown, and where. The picture is as large as it fits, times the zoom of the owner.
struct Viewport: Equatable {
  /// Of the screen of this device, in points.
  var room = CGSize.zero
  /// In pixels.
  var picture = CGSize.zero
  private(set) var zoom: CGFloat = 1
  /// How far the middle of the picture lies from the middle of the room.
  private(set) var offset = CGSize.zero

  static let closest: CGFloat = 6
  /// Taken over on a phone, where a whole page would be too small to hit anything.
  static let inControl: CGFloat = 1.45

  /// Points for one pixel.
  var scale: CGFloat {
    guard picture.width > 0, picture.height > 0 else { return 0 }
    return min(room.width / picture.width, room.height / picture.height) * zoom
  }

  /// Where the whole picture lies in the room, also what of it is not seen.
  var frame: CGRect {
    let size = CGSize(width: picture.width * scale, height: picture.height * scale)
    return CGRect(
      x: (room.width - size.width) / 2 + offset.width,
      y: (room.height - size.height) / 2 + offset.height, width: size.width, height: size.height)
  }

  mutating func show(_ picture: CGSize, in room: CGSize) {
    (self.picture, self.room) = (picture, room)
    clamp()
  }

  mutating func reset(to zoom: CGFloat = 1) {
    self.zoom = zoom
    offset = .zero
    clamp()
  }

  /// What lies under the fingers stays there.
  mutating func pinch(by change: CGFloat, at point: CGPoint) {
    guard change.isFinite, change > 0 else { return }
    let before = zoom
    zoom = min(max(zoom * change, 1), Self.closest)
    let turned = zoom / before
    let middle = CGPoint(x: room.width / 2 + offset.width, y: room.height / 2 + offset.height)
    offset.width += (middle.x - point.x) * (turned - 1)
    offset.height += (middle.y - point.y) * (turned - 1)
    clamp()
  }

  mutating func slide(by way: CGSize) {
    offset.width += way.width
    offset.height += way.height
    clamp()
  }

  /// A picture larger than the room fills it, and a smaller one stands in its middle.
  private mutating func clamp() {
    let far = CGSize(
      width: max(0, (picture.width * scale - room.width) / 2),
      height: max(0, (picture.height * scale - room.height) / 2))
    offset.width = min(max(offset.width, -far.width), far.width)
    offset.height = min(max(offset.height, -far.height), far.height)
  }

  /// The pixel under a point. Nil beside the picture, unless a button is held: then the nearest one.
  func pixel(_ point: CGPoint, isHeld: Bool = false) -> CGPoint? {
    let whole = frame
    guard scale > 0, isHeld || whole.contains(point) else { return nil }
    return CGPoint(
      x: min(max((point.x - whole.minX) / scale, 0), picture.width - 1),
      y: min(max((point.y - whole.minY) / scale, 0), picture.height - 1))
  }

  func point(_ pixel: CGPoint) -> CGPoint {
    CGPoint(x: frame.minX + pixel.x * scale, y: frame.minY + pixel.y * scale)
  }
}
