import SwiftUI

/// Draws a bot's words. Each block is drawn again only when its own text changed, so a long answer that is still being
/// written costs one paragraph per frame.
public struct MarkdownView: View {
  private let blocks: [Markdown.Block]
  private let isCut: Bool

  /// With a limit, a long text ends after so many blocks and says that there is more.
  public init(_ text: String, limit: Int? = nil) {
    let all = Markdown.blocks(text)
    blocks = limit.map { Array(all.prefix($0)) } ?? all
    isCut = blocks.count < all.count
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
        BlockView(block: block).equatable()
      }
      if isCut { Text("Open full screen for the rest").font(.footnote).foregroundStyle(Tint.quiet) }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .textSelection(.enabled)
  }
}

private struct BlockView: View, Equatable {
  let block: Markdown.Block

  var body: some View {
    switch block {
    case .paragraph(let text): Text(Markdown.inline(text)).lineSpacing(Space.hair)
    case .heading(let level, let text):
      Text(Markdown.inline(text)).font(level <= 2 ? .title3.bold() : .headline)
        .padding(.top, Space.xs)
        .accessibilityAddTraits(.isHeader)
    case .item(let level, let marker, let text): ItemView(level: level, marker: marker, text: text)
    case .code(let text): CodeView(text: text)
    case .quote(let text):
      Text(Markdown.inline(text)).foregroundStyle(Tint.quiet)
        .padding(.leading, Space.m)
        .overlay(alignment: .leading) {
          Capsule().fill(Tint.hairline).frame(width: Space.hair + 1)
        }
    case .table(let rows): TableGrid(rows: rows, limit: nil)
    case .rule: Divider().padding(.vertical, Space.xs)
    }
  }
}

private struct ItemView: View {
  let level: Int
  let marker: Markdown.Marker
  let text: String

  var body: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      switch marker {
      case .bullet: Text(verbatim: "•").foregroundStyle(Tint.quiet).accessibilityHidden(true)
      case .number(let number):
        Text(verbatim: "\(number).").foregroundStyle(Tint.quiet).monospacedDigit()
      case .box(let done):
        Image(systemName: done ? "checkmark.square" : "square").foregroundStyle(Tint.quiet)
          .accessibilityLabel(done ? "Done" : "Not done")
      }
      Text(Markdown.inline(text)).lineSpacing(Space.hair)
    }
    .padding(.leading, CGFloat(level) * Space.l)
    .accessibilityElement(children: .combine)
  }
}

private struct CodeView: View {
  let text: String

  var body: some View {
    ScrollView(.horizontal) {
      Text(verbatim: text).font(.callout.monospaced()).fixedSize().padding(Space.m)
    }
    .scrollIndicators(.hidden)
    .background(Tint.well, in: .rect(cornerRadius: Corner.small))
  }
}

/// A table that scrolls sideways when it is too wide. The first row holds the titles.
public struct TableGrid: View {
  private let rows: [[String]]
  private let more: Int
  @ScaledMetric(relativeTo: .callout) private var widest = Size.tableColumn

  public init(rows: [[String]], limit: Int?) {
    let shown = limit.map { min(rows.count, $0 + 1) } ?? rows.count
    self.rows = Array(rows.prefix(shown))
    more = rows.count - shown
  }

  public var body: some View {
    let width = rows.map(\.count).max() ?? 0
    VStack(alignment: .leading, spacing: Space.s) {
      ScrollView(.horizontal) {
        Grid(alignment: .topLeading, horizontalSpacing: Space.l, verticalSpacing: Space.s) {
          ForEach(Array(rows.enumerated()), id: \.offset) { index, row in
            GridRow {
              ForEach(0..<width, id: \.self) { column in
                cell(column < row.count ? row[column] : "", title: index == 0)
                  .gridColumnAlignment(isNumeric(column) ? .trailing : .leading)
              }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(label(row, index))
            if index < rows.count - 1 { Divider() }
          }
        }
        .padding(.vertical, Space.xs)
      }
      .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
      if more > 0 {
        Text("\(more) more rows").font(.footnote).foregroundStyle(Tint.quiet)
      }
    }
  }

  /// Numbers under each other are easier to compare from the right.
  private func isNumeric(_ column: Int) -> Bool {
    let cells = rows.dropFirst().compactMap { column < $0.count ? $0[column] : nil }
    return !cells.isEmpty
      && cells.allSatisfy { cell in
        cell.contains(where: \.isNumber) && !cell.contains(where: \.isLetter)
      }
  }

  private func cell(_ text: String, title: Bool) -> some View {
    AtMost(width: widest) {
      Text(Markdown.inline(text))
        .font(title ? .footnote.weight(.semibold) : .callout)
        .foregroundStyle(title ? Tint.quiet : Color.primary)
    }
  }

  /// "Name: Oat milk, Price: 2.10", so that a listener needs no second look at the titles.
  private func label(_ row: [String], _ index: Int) -> String {
    guard index > 0, let titles = rows.first else { return row.joined(separator: ", ") }
    return zip(titles, row).map { "\($0): \($1)" }.joined(separator: ", ")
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
