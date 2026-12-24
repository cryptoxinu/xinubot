import ImageIO
import SwiftUI

#if canImport(UIKit)
  import UIKit
#else
  import AppKit
#endif

/// What differs between iPhone and Mac and is too small for a seam.
public enum Compat {
  /// A picture from bytes this device already has, decoded and made smaller beside the main actor, so that a large
  /// photo does not hold up the scrolling. Nil when they are no picture.
  @concurrent nonisolated public static func picture(_ data: Data, longest: Int) async -> Image? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: longest,
    ]
    return CGImageSourceCreateWithData(data as CFData, nil)
      .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
      .map { Image(decorative: $0, scale: 1) }
  }

  public static func symbolExists(_ name: String) -> Bool {
    #if canImport(UIKit)
      UIImage(systemName: name) != nil
    #else
      NSImage(systemSymbolName: name, accessibilityDescription: nil) != nil
    #endif
  }

  public static func copy(_ text: String) {
    #if canImport(UIKit)
      UIPasteboard.general.string = text
    #else
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
    #endif
  }

  /// "This phone" and "This Mac": each app names itself.
  public static let deviceWord: String = {
    #if canImport(UIKit)
      "phone"
    #else
      "Mac"
    #endif
  }()

  @MainActor public static var deviceName: String {
    #if canImport(UIKit)
      UIDevice.current.name
    #else
      Host.current().localizedName ?? "Mac"
    #endif
  }

  /// A colour with one value for light and one for dark, each `0xRRGGBB`.
  public static func colour(light: UInt32, dark: UInt32) -> Color {
    #if canImport(UIKit)
      Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    #else
      Color(
        nsColor: NSColor(name: nil) {
          $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? rgb(dark) : rgb(light)
        })
    #endif
  }

  #if canImport(UIKit)
    private static func rgb(_ value: UInt32) -> UIColor {
      UIColor(red: part(value, 16), green: part(value, 8), blue: part(value, 0), alpha: 1)
    }
  #else
    private static func rgb(_ value: UInt32) -> NSColor {
      NSColor(srgbRed: part(value, 16), green: part(value, 8), blue: part(value, 0), alpha: 1)
    }
  #endif

  private static func part(_ value: UInt32, _ shift: UInt32) -> CGFloat {
    CGFloat((value >> shift) & 0xFF) / 255
  }

  /// The page colour behind lists, and the colour of a block that lies on it.
  public static var page: Color {
    #if canImport(UIKit)
      Color(uiColor: .systemGroupedBackground)
    #else
      Color(nsColor: .windowBackgroundColor)
    #endif
  }

  public static var block: Color {
    #if canImport(UIKit)
      Color(uiColor: .secondarySystemGroupedBackground)
    #else
      Color(nsColor: .controlBackgroundColor)
    #endif
  }

  public static var canvas: Color {
    #if canImport(UIKit)
      Color(uiColor: .systemBackground)
    #else
      Color(nsColor: .textBackgroundColor)
    #endif
  }
}

extension View {
  /// Titles in the bar on the iPhone; a Mac window has its own.
  @ViewBuilder public func inlineTitle() -> some View {
    #if os(iOS)
      navigationBarTitleDisplayMode(.inline)
    #else
      self
    #endif
  }

  /// Addresses, codes and names must not be corrected.
  @ViewBuilder public func plainEntry() -> some View {
    #if os(iOS)
      autocorrectionDisabled().textInputAutocapitalization(.never)
    #else
      autocorrectionDisabled()
    #endif
  }

  /// Over everything on the iPhone; a sheet of its own on the Mac.
  @ViewBuilder public func cover<Item: Identifiable, Content: View>(
    item: Binding<Item?>, @ViewBuilder content: @escaping (Item) -> Content
  ) -> some View {
    #if os(iOS)
      fullScreenCover(item: item, content: content)
    #else
      sheet(item: item) { content($0).frame(minWidth: 520, minHeight: 640) }
    #endif
  }
}
