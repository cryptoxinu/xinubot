import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XinuCompat
import XinuSync

/// Makes of a picture the copy that is sent: a JPEG, upright, no larger than a bot can use, with neither the place it was
/// taken nor what the camera noted (rule 3). Only the time stays, for "when did I take this?". What a file is, its bytes
/// say and never its name.
enum Preparation {
  static let longest = 2_048
  /// A picture this many times as long as it is wide is one of words, such as a chat in one long screenshot. It keeps
  /// the width of a phone, so that it can still be read.
  static let longShape = 3
  static let readableWidth = 1_290
  static let longPixels = 16_000_000
  /// A JPEG has no longer side.
  static let longestJPEG = 65_000
  static let quality = 0.85
  /// A photo may be larger than what can be sent, for its copy is not.
  static let largestRead = 200 * 1024 * 1024
  /// Decoding goes to the size of the copy at once, but a picture of this many points is no photo.
  static let mostPixels = 250_000_000

  /// What was made of a file.
  struct Ready: Sendable {
    /// What the file is.
    let type: UTType
    var isPicture = false
    /// What goes in its place, or nil when it goes as it is.
    var copy: PickedFile?
    /// The file itself tells where it was taken. Its copy never does.
    var hasPlace = false
  }

  /// `lend` puts a film where the system can read it, for it opens films only as files.
  @concurrent nonisolated static func of(
    _ file: PickedFile, lend: @Sendable (Data, String) async throws -> URL
  ) async -> Ready {
    if let picture = picture(file) { return picture }
    return await Film.ready(file, lend: lend) ?? Ready(type: file.type)
  }

  /// The kinds that the system tells by their first bytes. For others the name has to say that it is a picture.
  private static let certain: Set<UTType> = [
    .jpeg, .png, .gif, .heic, .heif, .tiff, .webP, .bmp,
  ]

  /// Nil when the system cannot read it, or when it is drawn by a program: an SVG goes as the file it is.
  private static func picture(_ file: PickedFile) -> Ready? {
    guard
      let source = CGImageSourceCreateWithData(
        file.data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
      let type = (CGImageSourceGetType(source) as String?).flatMap(UTType.init),
      type.conforms(to: .image), certain.contains(type) || file.type.conforms(to: .image)
    else { return nil }
    let count = CGImageSourceGetCount(source)
    guard count > 0 else { return nil }
    let first = CGImageSourceGetPrimaryImageIndex(source)
    var ready = Ready(type: type, isPicture: true)
    ready.hasPlace = (type == .tiff ? 0..<count : first..<first + 1).contains {
      hasPlace(notes(source, $0))
    }
    if count > 1, moves(type) {
      // It goes as it moves. Only a GIF can have its notes taken out here.
      if type == .gif, let plain = withoutNotes(gif: file.data), plain.count < file.data.count {
        ready.copy = PickedFile(data: plain, name: file.name, type: .gif)
      }
      return ready
    }
    let stem = (file.name as NSString).deletingPathExtension
    let name = stem.isEmpty ? "Picture" : stem
    if count > 1, type == .tiff {
      // The pages of a fax or of a scanner. When they make no PDF that can be sent, all of them go as they came.
      ready.copy = paper(source, count).map {
        PickedFile(data: $0, name: name + ".pdf", type: .pdf)
      }
      return ready
    }
    guard let copy = still(source, first) else { return file.isPhoto ? nil : ready }
    ready.copy = PickedFile(data: copy, name: name + ".jpg", type: .jpeg)
    return ready
  }

  /// Several pictures in one file are a film, a paper of pages, or else one picture in several forms.
  private static func moves(_ type: UTType) -> Bool {
    [.gif, .png, .webP, UTType("public.heics"), UTType("public.avis")].contains(type)
  }

  private static func notes(_ source: CGImageSource, _ index: Int) -> [CFString: Any] {
    CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any] ?? [:]
  }

  private static func hasPlace(_ about: [CFString: Any]) -> Bool {
    let gps = about[kCGImagePropertyGPSDictionary] as? [CFString: Any] ?? [:]
    let words = about[kCGImagePropertyIPTCDictionary] as? [CFString: Any] ?? [:]
    return [kCGImagePropertyGPSLatitude, kCGImagePropertyGPSDestLatitude].contains {
      gps[$0] != nil
    }
      || [
        kCGImagePropertyIPTCCity, kCGImagePropertyIPTCSubLocation,
        kCGImagePropertyIPTCProvinceState, kCGImagePropertyIPTCCountryPrimaryLocationName,
        kCGImagePropertyIPTCContentLocationName,
      ].contains { words[$0] != nil }
  }

  /// The longer side of the copy.
  static func side(_ width: Int, _ height: Int) -> Int {
    let (short, long) = (min(width, height), max(width, height))
    guard long > longShape * short else { return min(longest, long) }
    let share = min(
      Double(readableWidth) / Double(short),
      (Double(longPixels) / Double(short) / Double(long)).squareRoot(),
      Double(longestJPEG) / Double(long), 1)
    return max(1, Int(Double(long) * share))
  }

  private static func still(_ source: CGImageSource, _ index: Int) -> Data? {
    let about = notes(source, index)
    guard
      let width = about[kCGImagePropertyPixelWidth] as? Int,
      let height = about[kCGImagePropertyPixelHeight] as? Int,
      width > 0, height > 0, width <= mostPixels / height
    else { return nil }
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: side(width, height),
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary)
      .flatMap(onWhite).flatMap { jpeg($0, taken: taken(about)) }
  }

  /// Every page as a JPEG, on paper of its own size. Nil when one cannot be read, or when all are too much to be sent.
  private static func paper(_ source: CGImageSource, _ count: Int) -> Data? {
    let data = NSMutableData()
    guard let consumer = CGDataConsumer(data: data),
      let file = CGContext(consumer: consumer, mediaBox: nil, nil)
    else { return nil }
    for index in 0..<count {
      let isDrawn = autoreleasepool {
        guard let page = still(source, index), let bytes = CGDataProvider(data: page as CFData),
          let image = CGImage(
            jpegDataProviderSource: bytes, decode: nil, shouldInterpolate: true,
            intent: .defaultIntent)
        else { return false }
        var sheet = CGRect(origin: .zero, size: size(notes(source, index), image))
        file.beginPage(mediaBox: &sheet)
        file.draw(image, in: sheet)
        file.endPage()
        return data.length <= Workspace.largestFile
      }
      guard isDrawn else { return nil }
    }
    file.closePDF()
    return data.length <= Workspace.largestFile ? data as Data : nil
  }

  /// In points. A fax has other dots across than down, so its picture alone looks pressed.
  private static func size(_ about: [CFString: Any], _ image: CGImage) -> CGSize {
    guard let width = about[kCGImagePropertyPixelWidth] as? Int,
      let height = about[kCGImagePropertyPixelHeight] as? Int,
      let across = about[kCGImagePropertyDPIWidth] as? Double, across >= 36,
      let down = about[kCGImagePropertyDPIHeight] as? Double, down >= 36
    else { return CGSize(width: image.width, height: image.height) }
    let (x, y) = (Double(width) * 72 / across, Double(height) * 72 / down)
    // From the fifth on an orientation lies on its side.
    let isTurned = (about[kCGImagePropertyOrientation] as? Int ?? 1) > 4
    return isTurned ? CGSize(width: y, height: x) : CGSize(width: x, height: y)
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

  /// A GIF is a row of blocks. Its remarks, and what an app wrote for itself, are left out, and each picture stays as it
  /// is. Nil when the row is broken.
  static func withoutNotes(gif: Data) -> Data? {
    let bytes = [UInt8](gif)
    var kept: [UInt8] = []
    var at = 0
    func table(_ flags: UInt8) -> Int { flags & 0x80 == 0 ? 0 : 3 << (Int(flags & 7) + 1) }
    /// Past the pieces that follow, each with its length before it.
    func past(_ start: Int) -> Int? {
      var next = start
      while next < bytes.count {
        if bytes[next] == 0 { return next + 1 }
        next += Int(bytes[next]) + 1
      }
      return nil
    }
    guard bytes.count > 13 else { return nil }
    at = 13 + table(bytes[10])
    guard at < bytes.count else { return nil }
    kept += bytes[..<at]
    while at < bytes.count {
      let start = at
      switch bytes[at] {
      case 0x3b: return Data(kept + [0x3b])
      case 0x2c:
        guard at + 10 < bytes.count,
          let end = past(at + 11 + table(bytes[at + 9])), end <= bytes.count
        else { return nil }
        at = end
        kept += bytes[start..<at]
      case 0x21:
        guard at + 2 < bytes.count, let end = past(at + 2) else { return nil }
        at = end
        let isRemark = bytes[start + 1] == 0xfe
        // How often it runs is the one thing of this kind that belongs to the picture.
        let runs = [Array("NETSCAPE2.0".utf8), Array("ANIMEXTS1.0".utf8)]
        let isForeign =
          bytes[start + 1] == 0xff
          && !runs.contains(Array(bytes[start..<end].dropFirst(3).prefix(11)))
        if !isRemark, !isForeign { kept += bytes[start..<at] }
      default: return nil
      }
    }
    // Some programs leave the last byte out.
    return Data(kept + [0x3b])
  }
}
