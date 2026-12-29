import CoreGraphics
import Foundation
import ImageIO
import MacCore
import UniformTypeIdentifiers

enum Jpeg {
  /// Only the region around the control, from the same filtered capture used for the loan.
  static func preview(_ image: CGImage, center: ScreenPoint, size: ScreenSize) -> Data? {
    guard size.width > 0, size.height > 0 else { return nil }
    let width = InsideElement.regionWidth
    let height = InsideElement.regionHeight
    let bounds = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    let region = CGRect(
      x: center.x - width / 2, y: center.y - height / 2, width: width, height: height
    )
    .applying(CGAffineTransform(scaleX: bounds.width / size.width, y: bounds.height / size.height))
    .intersection(bounds)
    guard !region.isEmpty, let crop = image.cropping(to: region) else { return nil }
    for quality in [0.6, 0.3, 0.1] {
      if let data = pack(crop, quality: quality), data.count <= 300_000 { return data }
    }
    return nil
  }

  static func pack(_ image: CGImage, quality: Double) -> Data? {
    let data = NSMutableData()
    guard
      let target = CGImageDestinationCreateWithData(
        data, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(
      target, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
    return CGImageDestinationFinalize(target) ? data as Data : nil
  }
}
