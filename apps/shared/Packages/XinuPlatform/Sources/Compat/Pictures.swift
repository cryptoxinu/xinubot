import ImageIO
import SwiftUI
import UniformTypeIdentifiers

#if canImport(UIKit)
  import Photos
  import UIKit
#else
  import AppKit
#endif

/// What a picture is before it is drawn, from its first bytes.
public struct PictureFacts: Sendable, Equatable {
  public let type: UTType
  /// Upright.
  public let width: Int
  public let height: Int

  /// The kinds that are drawn in a talk. The system could draw more, a page of a PDF among them.
  private static let drawn: [UTType] = [.png, .jpeg, .gif, .webP, .heic, .heif, .tiff]
  /// Above this a picture is a file with a name (rule 13).
  static let mostPixels = 50_000_000
  static let mostBytes = 20_000_000

  /// Nil when the bytes are none of the kinds that are drawn, whatever the name of the file says.
  public init?(_ data: Data) {
    let options = [kCGImageSourceShouldCache: false] as CFDictionary
    guard let source = CGImageSourceCreateWithData(data as CFData, options),
      let type = (CGImageSourceGetType(source) as String?).flatMap(UTType.init),
      Self.drawn.contains(type),
      let all = CGImageSourceCopyPropertiesAtIndex(source, 0, options) as? [CFString: Any],
      let width = all[kCGImagePropertyPixelWidth] as? Int,
      let height = all[kCGImagePropertyPixelHeight] as? Int, width > 0, height > 0
    else { return nil }
    self.type = type
    // From the fifth on an orientation lies on its side.
    let isTurned = (all[kCGImagePropertyOrientation] as? Int ?? 1) > 4
    (self.width, self.height) = isTurned ? (height, width) : (width, height)
  }

  public func isDrawn(bytes: Int) -> Bool {
    let (pixels, isTooMuch) = width.multipliedReportingOverflow(by: height)
    return !isTooMuch && pixels <= Self.mostPixels && bytes <= Self.mostBytes
  }
}

extension Compat {
  /// A picture for a talk, or nil when it is too large for one or no picture at all. Then it is shown as a file.
  @concurrent nonisolated public static func talkPicture(
    _ data: Data, longest: Int
  ) async -> (image: Image, facts: PictureFacts)? {
    guard let facts = PictureFacts(data), facts.isDrawn(bytes: data.count),
      let image = await picture(data, longest: longest)
    else { return nil }
    return (image, facts)
  }

  /// Puts a picture on the pasteboard as it is, with its own type.
  public static func copy(picture data: Data) {
    let type = PictureFacts(data)?.type ?? .png
    #if canImport(UIKit)
      UIPasteboard.general.setData(data, forPasteboardType: type.identifier)
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setData(data, forType: .init(type.identifier))
    #endif
  }

  /// Whether "Save to Photos" is offered. On a Mac pictures are files.
  public static let hasPhotos = isPhone

  /// Adds a picture to the photo library. The system asks the owner once, and only for adding: the app never sees what
  /// lies in the library. False when they said no.
  @MainActor public static func saveToPhotos(_ data: Data) async throws -> Bool {
    #if canImport(UIKit)
      let answer = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
      guard answer == .authorized || answer == .limited else { return false }
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
      }
      return true
    #else
      return false
    #endif
  }
}
