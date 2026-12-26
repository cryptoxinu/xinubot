import Look
import SwiftUI

/// Draws a bot's words. Each block is drawn again only when its own text changed, so a long answer that is still being
/// written costs one paragraph per frame.
public struct MarkdownView: View {
  private let blocks: [Markdown.Block]
  private let more: (() -> Void)?

  /// With a limit, a long text ends after so many blocks, and `more` shows the rest.
  public init(_ text: String, limit: Int? = nil, more: (() -> Void)? = nil) {
    let all = Markdown.blocks(text)
    blocks = limit.map { Array(all.prefix($0)) } ?? all
    self.more = blocks.count < all.count ? more : nil
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.paragraph + Space.hair) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        BlockView(block: block).equatable()
      }
      if let more { QuietAction(to: Text("Read all of it"), id: "text.more", action: more) }
    }
    .textSelection(.enabled)
  }
}

/// The words of one block. Bold is semibold here, and a link is ink with a line under it.
private struct Styled: View {
  let text: String
  var font = Letters.message

  var body: some View { Text(words).font(font) }

  private var words: AttributedString {
    var words = Markdown.inline(text)
    for run in words.runs {
      if let intent = run.inlinePresentationIntent, intent.contains(.stronglyEmphasized) {
        words[run.range].font =
          intent.contains(.emphasized) ? font.semibold.italic() : font.semibold
        words[run.range].inlinePresentationIntent = intent.subtracting([
          .stronglyEmphasized, .emphasized,
        ])
      }
      if run.link != nil {
        words[run.range].foregroundColor = Tint.ink
        words[run.range].underlineStyle = .single
      }
    }
    return words
  }
}

private struct BlockView: View, Equatable {
  let block: Markdown.Block

  var body: some View {
    switch block {
    case .paragraph(let text): Styled(text: text)
    case .heading(let level, let text):
      Styled(text: text, font: level <= 2 ? Letters.lead : Letters.message.semibold)
        .padding(.top, Space.xs)
        .accessibilityAddTraits(.isHeader)
    case .item(let level, let marker, let text): ItemView(level: level, marker: marker, text: text)
    case .code(let text): CodeView(text: text)
    case .quote(let text):
      Styled(text: text).foregroundStyle(Tint.text2)
        .padding(.leading, Space.m)
        .overlay(alignment: .leading) {
          Capsule().fill(Tint.hairline).frame(width: Size.quote)
        }
    case .table(let rows): TableGrid(rows: rows, limit: nil)
    case .rule: Hairline().padding(.vertical, Space.xs)
    }
  }
}

private struct ItemView: View {
  let level: Int
  let marker: Markdown.Marker
  let text: String
  @ScaledMetric(relativeTo: .callout) private var hang = Space.xl

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: 0) {
      Group {
        switch marker {
        case .bullet: Text(verbatim: "•").accessibilityHidden(true)
        case .number(let number): Text(verbatim: "\(number).")
        case .box(let done):
          Image(systemName: done ? "checkmark.square" : "square")
            .accessibilityLabel(done ? "Done" : "Not done")
        }
      }
      .font(Letters.message).foregroundStyle(Tint.text2)
      .frame(minWidth: hang, alignment: .leading)
      Styled(text: text)
    }
    .padding(.leading, CGFloat(level) * Space.l)
    .accessibilityElement(children: .combine)
  }
}

private struct CodeView: View {
  let text: String

  var body: some View {
    ScrollView(.horizontal) {
      Text(verbatim: text).font(Letters.code).fixedSize().padding(Space.m)
    }
    .scrollIndicators(.hidden)
    .ground(.field)
  }
}

/// A table that scrolls sideways when it is too wide. The first row holds the titles.
public struct TableGrid: View {
  private let rows: [[String]]
  /// The last row adds up the others.
  private let hasSum: Bool
  /// The columns that stand to the right: numbers under each other are easier to compare from there.
  let numeric: Set<Int>
  @ScaledMetric(relativeTo: .callout) private var widest = Size.tableColumn
  @Environment(\.dynamicTypeSize) private var textSize

  public init(rows: [[String]], limit: Int?) {
    self.init(rows: rows, limit: limit, isNumber: Self.isNumber)
  }

  /// `isNumber` is asked once for each cell below the titles, however often the table is drawn.
  init(rows: [[String]], limit: Int?, isNumber: (String) -> Bool) {
    let shown = limit.map { min(rows.count, $0 + 1) } ?? rows.count
    self.rows = Array(rows.prefix(shown))
    hasSum = shown == rows.count && Self.isSum(Array(rows.dropFirst()))
    numeric = Self.numeric(self.rows, isNumber)
  }

  /// The last row adds up the ones above it, in every column that holds numbers.
  static func isSum(_ rows: [[String]]) -> Bool {
    guard rows.count > 2, let last = rows.last, last.count > 1 else { return false }
    let columns = (1..<last.count).compactMap { column -> Bool? in
      let numbers = rows.map { column < $0.count ? number($0[column]) : nil }
      guard let total = numbers.last ?? nil else { return nil }
      let parts = numbers.dropLast().compactMap(\.self)
      return parts.count == rows.count - 1 && parts.reduce(0, +) == total
    }
    return !columns.isEmpty && columns.allSatisfy(\.self)
  }

  /// "€1,284.50" as a number. Nil for words, dates and times.
  private static func number(_ text: String) -> Decimal? {
    let digits = text.filter { $0.isASCII && ($0.isNumber || $0 == "." || $0 == "-") }
    let rest = text.filter { !$0.isNumber && !".,-".contains($0) && !$0.isWhitespace }
    guard rest.count <= 3, digits.contains(where: \.isNumber),
      digits.count(where: { $0 == "." }) <= 1, digits.dropFirst().allSatisfy({ $0 != "-" })
    else { return nil }
    return Decimal(string: digits, locale: Locale(identifier: "en_US_POSIX"))
  }

  public var body: some View {
    if textSize.isAccessibilitySize {
      // Of columns this wide the screen shows one and a half, so a number would end at the edge.
      ViewThatFits(in: .horizontal) {
        grid
        list
      }
    } else {
      FullWidth { grid }
    }
  }

  /// Each row below its own name, with a title before every value.
  private var list: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(rows.enumerated()).dropFirst(), id: \.offset) { index, row in
        if index > 1 { Hairline() }
        VStack(alignment: .leading, spacing: Space.xs) {
          ForEach(Array(titled(row).enumerated()), id: \.offset) { column, pair in
            if column == 0 {
              Text(Markdown.inline(pair.value)).font(Letters.detail.semibold)
            } else if !pair.value.isEmpty {
              VStack(alignment: .leading, spacing: 0) {
                Text(Markdown.inline(pair.title)).font(Letters.small).foregroundStyle(Tint.text2)
                Text(Markdown.inline(pair.value)).font(Letters.detail).monospacedDigit().exactly()
              }
            }
          }
        }
        .foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, Self.edge)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
        .accessibilityLabel(label(row, index))
      }
    }
  }

  private var grid: some View {
    let width = rows.map(\.count).max() ?? 0
    return
      Grid(alignment: .topLeading, horizontalSpacing: Space.l, verticalSpacing: 0) {
        ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
          if index > 0 { Hairline().gridCellUnsizedAxes(.horizontal) }
          GridRow {
            ForEach(0..<width, id: \.self) { column in
              cell(column < row.count ? row[column] : "", index)
                .gridColumnAlignment(numeric.contains(column) ? .trailing : .leading)
                // The first column takes what the others leave.
                .frame(maxWidth: column == 0 ? .infinity : nil, alignment: .topLeading)
            }
          }
          .padding(.top, index == 0 ? Space.hair : Self.edge).padding(.bottom, Self.edge)
          .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
          .accessibilityLabel(label(row, index))
        }
      }
  }

  private static var edge: CGFloat { Space.s + 1 }

  /// Worked out once for a table, for it reads every cell.
  private static func numeric(_ rows: [[String]], _ isNumber: (String) -> Bool) -> Set<Int> {
    var (all, words): (Set<Int>, Set<Int>) = ([], [])
    for row in rows.dropFirst() {
      for (column, cell) in row.enumerated() {
        all.insert(column)
        if !isNumber(cell) { words.insert(column) }
      }
    }
    return all.subtracting(words)
  }

  nonisolated static func isNumber(_ cell: String) -> Bool {
    cell.contains(where: \.isNumber) && !cell.contains(where: \.isLetter)
  }

  /// Every value of a row with its title. A value beyond the titles is called by its column, so that none is lost.
  func titled(_ row: [String]) -> [(title: String, value: String)] {
    row.enumerated().map { column, value in
      let title = rows.first.flatMap { column < $0.count ? $0[column] : nil } ?? ""
      return (title.isEmpty ? "Column \(column + 1)" : title, value)
    }
  }

  private func cell(_ text: String, _ row: Int) -> some View {
    let isSum = hasSum && row == rows.count - 1
    return AtMost(width: widest) {
      Text(Markdown.inline(text))
        .font(row == 0 ? Letters.small : isSum ? Letters.detail.semibold : Letters.detail)
        .monospacedDigit()
        .foregroundStyle(row == 0 ? Tint.text2 : Tint.ink)
    }
  }

  /// "Name: Oat milk, Price: 2.10", so that a listener needs no second look at the titles.
  func label(_ row: [String], _ index: Int) -> String {
    guard index > 0 else { return row.joined(separator: ", ") }
    return titled(row).map { "\($0.title): \($0.value)" }.joined(separator: ", ")
  }
}

/// Fills the width while the content fits into it, and scrolls sideways when it does not.
private struct FullWidth<Content: View>: View {
  @ViewBuilder let content: Content

  var body: some View {
    ViewThatFits(in: .horizontal) {
      content
      ScrollView(.horizontal) { content }.scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    }
  }
}

/// As wide as its content wants to be, up to a limit; then it breaks lines.
private struct AtMost: Layout {
  let width: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let content = subviews.first else { return .zero }
    let wanted = content.sizeThatFits(.unspecified)
    return wanted.width <= width
      ? wanted : content.sizeThatFits(ProposedViewSize(width: width, height: nil))
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}
