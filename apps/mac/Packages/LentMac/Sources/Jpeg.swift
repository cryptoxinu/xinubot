import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum Jpeg {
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
