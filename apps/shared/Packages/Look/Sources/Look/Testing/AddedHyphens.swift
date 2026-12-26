#if DEBUG
  import SwiftUI

  /// Finds the hyphens that the system puts into a word at the end of a line. Nobody who reads an address can tell such
  /// a hyphen from one that belongs to it.
  @MainActor public enum AddedHyphens {
    public struct Found: Equatable {
      /// How many texts were looked at, in how many of them a hyphen was added, and how many are cut and end in dots.
      public var texts = 0
      public var hyphens = 0
      public var cut = 0
    }

    private final class Box {
      var found = Found()

      func take(_ new: Found) -> some View {
        found = new
        return Color.clear
      }
    }

    /// What `ScrollView` holds is not drawn here, so a page is given without it.
    public static func look(
      at view: some View, width: CGFloat = 393, size: DynamicTypeSize = .accessibility5
    ) -> Found {
      let box = Box()
      let drawn = view.frame(width: width).environment(\.dynamicTypeSize, size)
        .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
          box.take(count(layouts.map(\.layout)))
        }
        .background(Tint.canvas)
      // Nothing was looked at when there is no picture, and the test says so.
      return ImageRenderer(content: drawn).whole == nil ? Found() : box.found
    }

    /// The letters with which the lines of a text begin, counted from its first one.
    public static func starts(
      of text: Text, width: CGFloat, size: DynamicTypeSize = .accessibility5
    ) -> [Int] {
      let box = Starts()
      let drawn = text.frame(width: width).environment(\.dynamicTypeSize, size)
        .overlayPreferenceValue(Text.LayoutKey.self) { layouts in
          box.take(layouts.flatMap(\.layout))
        }
      return ImageRenderer(content: drawn).whole == nil ? [] : box.found
    }

    private final class Starts {
      var found: [Int] = []

      func take(_ lines: [Text.Layout.Line]) -> some View {
        let firsts = lines.compactMap { line in line.flatMap(\.characterIndices).min() }
        found = firsts.map { firsts[0].distance(to: $0) }
        return Color.clear
      }
    }

    /// An added hyphen has the index of the letter that the next line begins with.
    private static func count(_ layouts: [Text.Layout]) -> Found {
      let hyphens = layouts.count { layout in
        let lines = layout.map { Set($0.flatMap(\.characterIndices)) }
        return zip(lines, lines.dropFirst()).contains { !$0.isDisjoint(with: $1) }
      }
      return Found(
        texts: layouts.count, hyphens: hyphens, cut: layouts.count(where: \.isTruncated))
    }
  }
#endif
