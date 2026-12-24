import CoreGraphics
import Foundation
import ImageIO

/// Why a file gives nothing. The words go to the owner, and name no file.
public struct MediaFault: Error, Equatable {
  public enum Code: String, Sendable {
    case tooLarge = "too_large"
    case invalidFile = "invalid_file"
    /// Nothing is wrong with the file. It may go well the next time.
    case notNow = "not_now"
  }
  public let code: Code
  public let message: String
  public init(_ code: Code, _ message: String) {
    self.code = code
    self.message = message
  }
}

public enum MediaLimits {
  /// Asked of the header, before room for a single pixel is taken (L48, rule 14).
  public static let pixels = 50_000_000
  /// What a model gets, at its long side.
  public static let modelSide = 1_568
  /// Words are read from a larger copy, as small print is lost in the one for a model.
  public static let readingSide = 4_000
  public static let pages = 100_000
  public static let quality = 0.85
  /// For the reader of words, which must not take a smudge of the copy for a sign.
  public static let readingQuality = 0.95
}

/// A picture as it is drawn, upright and in one frame, with nothing of what the camera wrote beside it.
public struct Drawn {
  public let image: CGImage
  /// The day and time that the camera noted, as `2026-05-04T09:30:00`. It has no zone, so none is made up.
  public var takenAt: String?
  /// Of a PDF.
  public var pages: Int?
}

/// Opens the first frame of a picture, or one page of a PDF, no larger than `side`.
public func open(_ data: Data, page: Int?, side: Int) throws -> Drawn {
  if data.prefix(1024).range(of: Data("%PDF-".utf8)) != nil {
    return try pageOf(data, page ?? 1, side: side)
  }
  guard page == nil || page == 1 else {
    throw MediaFault(.invalidFile, "a picture has one page")
  }
  return try pictureOf(data, side: side)
}

/// Opens what `draw` has made, for a step that works in no sandbox: a JPEG by its first bytes and by what the system
/// takes it for, and nothing else. A file that has broken `draw` could hand itself on in its place.
public func openOwn(_ data: Data) throws -> CGImage {
  guard data.starts(with: [0xff, 0xd8, 0xff]) else {
    throw MediaFault(.invalidFile, "this is not what was drawn here")
  }
  return try pictureOf(data, side: MediaLimits.readingSide, of: ["public.jpeg"]).image
}

private func pictureOf(_ data: Data, side: Int, of kinds: Set<String> = formats) throws -> Drawn {
  let isBroken = MediaFault(.invalidFile, "this is no picture that this Mac can read")
  let plain = [kCGImageSourceShouldCache: false] as CFDictionary
  guard let source = CGImageSourceCreateWithData(data as CFData, plain),
    let type = CGImageSourceGetType(source) as String?, kinds.contains(type),
    let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, plain) as? [CFString: Any],
    let width = facts[kCGImagePropertyPixelWidth] as? Int,
    let height = facts[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
  else { throw isBroken }
  let (count, isOver) = width.multipliedReportingOverflow(by: height)
  guard !isOver, count <= MediaLimits.pixels else {
    throw MediaFault(.tooLarge, "the picture has more than 50 megapixels")
  }
  let how =
    [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: min(side, max(width, height)),
      kCGImageSourceShouldCacheImmediately: true,
    ] as CFDictionary
  guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, how) else { throw isBroken }
  let camera = facts[kCGImagePropertyExifDictionary] as? [CFString: Any]
  return Drawn(
    image: try flat(image),
    takenAt: (camera?[kCGImagePropertyExifDateTimeOriginal] as? String).flatMap(plainDate))
}

/// What people send and what screens make. Each further format is one more reader that a made-up file could break, and a
/// drawing in SVG is a program.
private let formats: Set<String> = [
  "public.png", "public.jpeg", "public.heic", "public.heif", "public.avif", "public.tiff",
  "com.compuserve.gif", "com.microsoft.bmp", "org.webmproject.webp",
]

private func plainDate(_ text: String) -> String? {
  guard let m = text.wholeMatch(of: /(\d{4}):(\d{2}):(\d{2}) (\d{2}:\d{2}:\d{2})/), m.1 != "0000"
  else { return nil }
  return "\(m.1)-\(m.2)-\(m.3)T\(m.4)"
}

private func pageOf(_ data: Data, _ n: Int, side: Int) throws -> Drawn {
  guard let provider = CGDataProvider(data: data as CFData), let file = CGPDFDocument(provider)
  else { throw MediaFault(.invalidFile, "this PDF is damaged") }
  guard file.isUnlocked || file.unlockWithPassword("") else {
    throw MediaFault(.invalidFile, "this PDF opens only with a password")
  }
  guard file.numberOfPages <= MediaLimits.pages, let page = file.page(at: n) else {
    throw MediaFault(.invalidFile, "this PDF has no page \(n)")
  }
  let box = page.getBoxRect(.cropBox)
  let isTurned = page.rotationAngle % 180 != 0
  let size = isTurned ? CGSize(width: box.height, height: box.width) : box.size
  guard size.width >= 1, size.height >= 1, size.width.isFinite, size.height.isFinite else {
    throw MediaFault(.invalidFile, "page \(n) has no size")
  }
  let scale = CGFloat(side) / max(size.width, size.height)
  let (width, height) = (
    max(1, Int((size.width * scale).rounded())), max(1, Int((size.height * scale).rounded()))
  )
  let context = try canvas(width, height)
  // `getDrawingTransform` never enlarges, so the scale is set apart from it.
  context.scaleBy(x: scale, y: scale)
  context.concatenate(
    page.getDrawingTransform(
      .cropBox, rect: CGRect(origin: .zero, size: size), rotate: 0, preserveAspectRatio: true))
  context.interpolationQuality = .high
  context.drawPDFPage(page)
  return Drawn(image: try made(context), pages: file.numberOfPages)
}

/// On white, as a JPEG has no see-through parts, and in the one colour space that every reader knows.
private func flat(_ image: CGImage) throws -> CGImage {
  let context = try canvas(image.width, image.height)
  context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
  return try made(context)
}
private func canvas(_ width: Int, _ height: Int) throws -> CGContext {
  guard let space = CGColorSpace(name: CGColorSpace.sRGB),
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { throw MediaFault(.notNow, "there is no room to draw it now") }
  context.setFillColor(CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 1))
  context.fill(CGRect(x: 0, y: 0, width: width, height: height))
  return context
}
private func made(_ context: CGContext) throws -> CGImage {
  guard let image = context.makeImage() else {
    throw MediaFault(.notNow, "there is no room to draw it now")
  }
  return image
}

public func jpeg(_ image: CGImage, quality: Double = MediaLimits.quality) throws -> Data {
  let out = NSMutableData()
  guard
    let target = CGImageDestinationCreateWithData(
      out, "public.jpeg" as CFString, 1, nil)
  else { throw MediaFault(.notNow, "it cannot be written as a JPEG now") }
  CGImageDestinationAddImage(
    target, image,
    [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
  guard CGImageDestinationFinalize(target) else {
    throw MediaFault(.notNow, "it cannot be written as a JPEG now")
  }
  return out as Data
}
