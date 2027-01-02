import SwiftUI

/// One row of a comparison, as wide as the Mac has it.
public struct Offer: Sendable, Equatable, Identifiable {
  public let name: String
  public let source: String
  public let price: String
  public let fees: String
  public let total: String
  public let seen: String
  public var isPick = false
  /// Why it has no price. It then stands in the place of the three sums.
  public var notChecked: String?
  public var id: String { name + source }

  public init(
    _ name: String, source: String, price: String = "", fees: String = "", total: String = "",
    seen: String, isPick: Bool = false, notChecked: String? = nil
  ) {
    self.name = name
    self.source = source
    self.price = price
    self.fees = fees
    self.total = total
    self.seen = seen
    self.isPick = isPick
    self.notChecked = notChecked
  }
}

/// Offers of one kind below each other, with price, fees, total and the time each was seen.
public struct OfferTable: View {
  private let title: String
  private let offers: [Offer]

  public init(_ title: String, _ offers: [Offer]) {
    self.title = title
    self.offers = offers
  }

  public var body: some View {
    ViewThatFits(in: .horizontal) {
      wide.frame(
        minWidth: Size.Mac.offerTable, idealWidth: Size.Mac.offerTable, maxWidth: .infinity)
      narrow
    }
    .monospacedDigit()
  }

  private var wide: some View {
    VStack(spacing: 0) {
      line(Text(verbatim: title), ["Price", "Fees", "Total", "Seen"].map { Text($0) })
        .font(Letters.small).foregroundStyle(Tint.text2).padding(.bottom, Space.tight)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
      ForEach(offers) { offer in
        Hairline()
        row(offer).padding(.vertical, Space.ten)
          .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
          .accessibilityLabel(Self.words(offer))
      }
    }
  }

  /// With very large letters: the total beside the name, and what it is made of below.
  private var narrow: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(verbatim: title).font(Letters.small).foregroundStyle(Tint.text2)
        .padding(.bottom, Space.tight).accessibilityAddTraits(.isHeader)
      ForEach(offers) { offer in
        Hairline()
        VStack(alignment: .leading, spacing: Space.hair) {
          if offer.isPick { Tag("Pick") }
          HStack(alignment: .firstTextBaseline, spacing: Size.Mac.offerGap) {
            name(offer).frame(maxWidth: .infinity, alignment: .leading)
            if offer.notChecked == nil {
              Text(verbatim: offer.total).font(Letters.row.semibold).foregroundStyle(Tint.ink)
            }
          }
          Text(verbatim: offer.source)
          if let why = offer.notChecked {
            Text(verbatim: why)
          } else {
            Text("Price \(offer.price), fees \(offer.fees)")
          }
          Text("Seen \(offer.seen)")
        }
        .font(Letters.small).foregroundStyle(Tint.text2)
        .frame(maxWidth: .infinity, alignment: .leading).padding(.vertical, Space.ten)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
        .accessibilityLabel(Self.words(offer))
      }
    }
  }

  /// "Larkwing award, 42,000 pts + 96 EUR, larkwing.example, seen 9:52, picked"
  static func words(_ offer: Offer) -> String {
    let sum = offer.notChecked ?? offer.total
    let parts: [String?] = [
      offer.name, sum,
      offer.notChecked == nil && !offer.fees.isEmpty ? "fees \(offer.fees)" : nil, offer.source,
      "seen \(offer.seen)", offer.isPick ? "picked" : nil,
    ]
    return parts.compactMap(\.self).filter { !$0.isEmpty }.joined(separator: ", ")
  }

  private func row(_ offer: Offer) -> some View {
    HStack(alignment: .top, spacing: Size.Mac.offerGap) {
      VStack(alignment: .leading, spacing: 0) {
        if offer.isPick {
          ViewThatFits(in: .horizontal) {
            HStack(spacing: Space.paragraph) {
              name(offer).lineLimit(1)
              Tag("Pick")
            }
            VStack(alignment: .leading, spacing: Space.hair) {
              Tag("Pick")
              name(offer)
            }
          }
        } else {
          name(offer)
        }
        Text(verbatim: offer.source).font(Letters.small).foregroundStyle(Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      if let why = offer.notChecked {
        Text(verbatim: why).foregroundStyle(Tint.text2)
          .frame(
            width: Self.columns.dropLast().reduce(0, +) + 2 * Size.Mac.offerGap, alignment: .leading
          )
        cell(Text(verbatim: offer.seen), 3)
      } else {
        cell(Text(verbatim: offer.price), 0)
        cell(Text(verbatim: offer.fees), 1)
        cell(Text(verbatim: offer.total).font(Letters.row.semibold), 2)
        cell(Text(verbatim: offer.seen), 3)
      }
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
  }

  private func name(_ offer: Offer) -> some View {
    Text(verbatim: offer.name).font(Letters.row).foregroundStyle(Tint.ink)
  }

  private func line(_ first: Text, _ others: [Text]) -> some View {
    HStack(alignment: .top, spacing: Size.Mac.offerGap) {
      first.frame(maxWidth: .infinity, alignment: .leading)
      ForEach(others.indices, id: \.self) { cell(others[$0], $0) }
    }
  }

  private func cell(_ text: Text, _ column: Int) -> some View {
    text.lineLimit(1).minimumScaleFactor(0.8)
      .frame(width: Self.columns[column], alignment: .trailing)
  }

  /// The gap belongs to the column in the drawing, so it goes off each of them.
  private static var columns: [CGFloat] { Size.Mac.offerColumns.map { $0 - Size.Mac.offerGap } }
}
