import SwiftUI
import XinuCompat

/// The chosen part of a segment: a little raised in the light, a stronger tone of the same ground in the dark.
public struct SegmentThumb: View {
  @Environment(\.colorScheme) private var scheme

  public init() {}

  public var body: some View {
    let isDark = scheme == .dark
    Capsule()
      .fill(isDark ? AnyShapeStyle(Tint.ink.opacity(0.24)) : AnyShapeStyle(Tint.raised))
      .shadow(color: .black.opacity(isDark ? 0 : 0.12), radius: 1.5, y: 1)
  }
}

/// A few words on a picture, on a dark pill that reads on any of them.
public struct PictureLabel: View {
  private let words: String

  public init(_ words: String) { self.words = words }

  public var body: some View {
    Text(verbatim: words).letters(.caption).foregroundStyle(Color.white).lineLimit(1)
      .dynamicTypeSize(...DynamicTypeSize.xLarge)
      .padding(.horizontal, 9).frame(minHeight: KitSize.caption)
      .background(Color(red: 30 / 255, green: 30 / 255, blue: 30 / 255).opacity(0.62), in: .capsule)
  }
}

/// On the first picture of a clip.
public struct PlayMark: View {
  public init() {}

  public var body: some View {
    Image(systemName: "play.fill").font(KitSymbol.play).foregroundStyle(Color.white)
      .frame(width: Size.touch, height: Size.touch)
      .background(Color.black.opacity(0.55), in: .circle)
      .accessibilityHidden(true)
  }
}

/// The white line between two pictures, with its round handle.
public struct PictureDivider: View {
  public init() {}

  public var body: some View {
    ZStack {
      Rectangle().fill(Color.white).frame(width: KitSize.divider)
      HStack(spacing: Space.xs) {
        Image(systemName: "chevron.left")
        Image(systemName: "chevron.right")
      }
      // One points to each side, whichever way the words run.
      .environment(\.layoutDirection, .leftToRight)
      .font(KitSymbol.chevron).foregroundStyle(Tint.onPaper)
      .frame(width: KitSize.handle, height: KitSize.handle)
      .background(Color.white, in: .circle)
      .shadow(color: .black.opacity(0.25), radius: 4, y: 2)
    }
  }
}

/// The white disc that a finger pulls along a track.
public struct SliderThumb: View {
  public init() {}

  public var body: some View {
    Circle().fill(Color.white)
      .overlay { Circle().stroke(Color.black.opacity(0.14), lineWidth: Size.line) }
      .shadow(color: .black.opacity(0.2), radius: 3, y: 2)
      .frame(width: KitSize.thumb, height: KitSize.thumb)
  }
}
