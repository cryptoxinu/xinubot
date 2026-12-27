import SwiftUI
import XinuProtocol

/// Name and avatar of a bot, as its own files give them.
public struct BotFace: Sendable, Equatable {
  public let slug: Slug
  public let name: String
  public let shape: AvatarShape
  public let colour: AvatarColour
  public let picture: Sha256?

  public init(_ bot: BotRecord) {
    self.init(
      slug: bot.slug, name: bot.name, shape: bot.look?.shape, colour: bot.look?.colour,
      picture: bot.look?.gone == true ? nil : bot.look?.picture)
  }

  /// Names that are not known, and those that are missing, give the look that the slug stands for.
  public init(
    slug: Slug, name: String, shape: String? = nil, colour: String? = nil, picture: Sha256? = nil
  ) {
    let standing = Self.standing(for: slug)
    self.init(
      slug: slug, name: name, shape: shape.flatMap(AvatarShape.init) ?? standing.shape,
      colour: colour.flatMap(Self.colour) ?? standing.colour, picture: picture)
  }

  public init(
    slug: Slug, name: String, shape: AvatarShape, colour: AvatarColour, picture: Sha256? = nil
  ) {
    self.slug = slug
    self.name = name
    self.shape = shape
    self.colour = colour
    self.picture = picture
  }

  /// The app itself, for what no bot said.
  public static let app = BotFace(slug: "", name: "Xinu Bot", shape: .pebble, colour: .ink)

  /// A name of the twelve, or the nearest of them to a number such as `#1E8E5A`.
  private static func colour(_ text: String) -> AvatarColour? {
    if let named = AvatarColour(rawValue: text) { return named }
    guard text.hasPrefix("#"), text.count == 7 else { return nil }
    return UInt32(text.dropFirst(), radix: 16).map(AvatarColour.nearest)
  }

  /// Always the same for a slug, on every device and in every version.
  static func standing(for slug: String) -> (shape: AvatarShape, colour: AvatarColour) {
    let sum = slug.unicodeScalars.reduce(UInt32(7)) { ($0 &* 31) &+ $1.value }
    let (shapes, colours) = (AvatarShape.allCases, AvatarColour.allCases)
    return (
      shapes[Int(sum) % shapes.count], colours[Int(sum / UInt32(shapes.count)) % colours.count]
    )
  }
}
