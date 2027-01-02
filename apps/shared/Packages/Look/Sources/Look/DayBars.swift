import SwiftUI

/// A few days or weeks beside each other, each as high as its part of the largest one, or of `most` where the whole is
/// known. The last one is now.
public struct DayBars: View {
  public struct Day: Identifiable, Sendable {
    public let id: String
    /// Its letter below the bar, and what a listener hears.
    let letter: String
    let name: String
    let value: Double
    let words: String

    public init(id: String, letter: String, name: String, value: Double, words: String) {
      self.id = id
      self.letter = letter
      self.name = name
      self.value = value
      self.words = words
    }
  }

  private let days: [Day]
  private let most: Double?

  public init(_ days: [Day], most: Double? = nil) {
    self.days = days
    self.most = most
  }

  public var body: some View {
    let most = most ?? max(days.map(\.value).max() ?? 0, .leastNonzeroMagnitude)
    HStack(alignment: .bottom, spacing: Space.s) {
      ForEach(days) { day in
        let isToday = day.id == days.last?.id
        VStack(spacing: Space.xs) {
          // A day without anything keeps a line, so that it is not taken for a missing one.
          RoundedRectangle(cornerRadius: Self.corner)
            .fill(isToday ? Tint.ink : Tint.fill)
            .frame(height: max(Size.bar, Self.height * day.value / most))
          Text(verbatim: day.letter).font(isToday ? Letters.tiny : Letters.caption)
            .foregroundStyle(isToday ? Tint.ink : Tint.text2)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
        .accessibilityLabel(Text(verbatim: day.name))
        .accessibilityValue(Text(verbatim: day.words))
      }
    }
    .frame(height: Self.height + Size.key, alignment: .bottom)
  }

  private static let height: CGFloat = 72
  private static let corner: CGFloat = 6
}
