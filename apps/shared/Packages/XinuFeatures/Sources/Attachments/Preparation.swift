import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XinuCompat
import XinuSync

/// Makes of a picture the copy that is sent: a JPEG, upright, no larger than a bot can use, with neither the place it was
/// taken nor what the camera noted (rule 3). Only the time stays, for "when did I take this?".
enum Preparation {
  static let longest = 2_048
  static let quality = 0.85
  /// A photo may be larger than what can be sent, for its copy is not.
  static let largestRead = 200 * 1024 * 1024
  /// Decoding goes to the size of the copy at once, but a picture of this many points is no photo.
  static let mostPixels = 250_000_000

  struct Prepared: Sendable {
    let data: Data
    let name: String
    static let mediaType = "image/jpeg"
  }

  /// Nil when the system cannot read it, or when it is drawn by a program: an SVG goes as the file it is.
  @concurrent nonisolated static func copy(of file: PickedFile) async -> Prepared? {
    guard file.type.conforms(to: .image), !file.type.conforms(to: .svg),
      let source = CGImageSourceCreateWithData(
        file.data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      let about = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
      let width = about[kCGImagePropertyPixelWidth] as? Int,
      let height = about[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= mostPixels / height
    else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: min(longest, max(width, height)),
    ]
    guard
      let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
        .flatMap(onWhite),
      let data = jpeg(image, taken: taken(about))
    else { return nil }
    let stem = (file.name as NSString).deletingPathExtension
    return Prepared(data: data, name: (stem.isEmpty ? "Picture" : stem) + ".jpg")
  }

  /// A JPEG has no transparency, and what was transparent would come out black.
  private static func onWhite(_ image: CGImage) -> CGImage? {
    switch image.alphaInfo {
    case .none, .noneSkipFirst, .noneSkipLast: return image
    default: break
    }
    guard
      let space = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    else { return nil }
    let whole = CGRect(x: 0, y: 0, width: image.width, height: image.height)
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(whole)
    context.draw(image, in: whole)
    return context.makeImage()
  }

  private static func taken(_ about: [CFString: Any]) -> [CFString: Any] {
    let timeKeys = [
      kCGImagePropertyExifDateTimeOriginal, kCGImagePropertyExifOffsetTimeOriginal,
    ]
    let notes = about[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]
    return notes.filter { timeKeys.contains($0.key) && $0.value is String }
  }

  private static func jpeg(_ image: CGImage, taken: [CFString: Any]) -> Data? {
    let data = NSMutableData()
    guard
      let file = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
    else { return nil }
    var options: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: quality]
    if !taken.isEmpty { options[kCGImagePropertyExifDictionary] = taken }
    CGImageDestinationAddImage(file, image, options as CFDictionary)
    return CGImageDestinationFinalize(file) ? data as Data : nil
  }
}
