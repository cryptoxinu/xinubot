import Look
import SwiftUI
import XinuProtocol

/// Things compared by the same few facts: a table where there is room for one, rows everywhere else.
struct TableView: View {
  let block: TableBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    WithClock { clock in
      let words = TableWords(
        block, clock, model.parts(of: .table(block), in: form, clock),
        sort: model.ruling[Rules.key(block.id, .sort)]?.text, readAt: model.view.asOf)
      let isTable = Size.target == Size.pointer && form != .card && !size.isAccessibilitySize
      let spans = isTable ? words.spans() : []
      let shared = isTable ? nil : words.rows(isNarrow: form == .card, once: true).word
      KitGroup(
        title: block.title, aside: block.aside?.amount(clock, in: model.view) ?? shared,
        action: model.action(block.action)
      ) {
        VStack(alignment: .leading, spacing: isTable ? KitSpace.macPage : 0) {
          let unshown = model.unshown(.table(block))
          if words.groups.isEmpty, words.notes.isEmpty {
            if unshown == nil { NothingLine(hasRows: !block.rows.isEmpty) }
          } else if isTable, TableWords.width(spans) <= KitSize.tableSure {
            TableGrid(words: words, spans: spans)
          } else if isTable {
            // Columns that do not fit side by side become facts of rows. None is cut.
            ViewThatFits(in: .horizontal) {
              TableGrid(words: words, spans: spans, isMeasured: true)
              rows(words)
            }
          } else {
            rows(words, says: true)
          }
          if !words.notes.isEmpty {
            VStack(spacing: 0) {
              ForEach(Array(words.notes.enumerated()), id: \.offset) {
                RowView(row: words.note($1))
              }
            }
          }
          if let unshown { NothingLine(unshown).padding(.top, isTable ? 0 : Space.xs) }
        }
      }
    }
  }

  /// `says`: the heading over them says the word that all of their numbers share.
  private func rows(_ words: TableWords, says: Bool = false) -> some View {
    let all = words.rows(isNarrow: form == .card, once: says).rows
    return VStack(alignment: .leading, spacing: form == .card ? KitSpace.card : KitSpace.page) {
      ForEach(Array(words.groups.enumerated()), id: \.offset) { place, group in
        KitGroup(title: group.name, aside: group.name == nil ? nil : "\(group.count)") {
          RowStack(count: group.rows.count) {
            rows(group, all[place], words, isLast: place == words.groups.count - 1)
          }
        }
      }
    }
  }

  @ViewBuilder private func rows(
    _ group: TableWords.Group, _ rows: [ListRowWords], _ words: TableWords, isLast: Bool
  ) -> some View {
    let above = rows.count - group.rowsBelowMore
    ForEach(Array(rows.prefix(above).enumerated()), id: \.offset) { RowView(row: $1) }
    if let more = group.more ?? (isLast ? block.more : nil) {
      MoreLine(words: more, indent: words.hasScore ? KitSize.rowNumber + KitSpace.row : 0)
    }
    ForEach(Array(rows.dropFirst(above).enumerated()), id: \.offset) { RowView(row: $1) }
    if isLast, let foot = words.foot(isNarrow: form == .card) { RowView(row: foot) }
  }
}

/// The table of the Mac: hairlines between rows, numbers under each other, the total in bold.
private struct TableGrid: View {
  let words: TableWords
  let spans: [TableWords.Span]
  /// Asked whether it fits, it names the room that a name needs, and not the whole length of the longest.
  var isMeasured = false
  @Environment(KitModel.self) private var model
  @Environment(\.kitTap) private var tap
  @Environment(\.kitForm) private var form
  @Environment(\.kitIsPicture) private var isPicture
  /// How wide the columns of a long table are, by their longest words.
  @State private var widths: [String: CGFloat] = [:]

  private var count: Int { words.groups.reduce(0) { $0 + $1.rows.count } }
  /// With many rows, or beside the talk, the facts stand on the line of the name.
  private var isTight: Bool { form == .panel || words.block.rows.count > 8 }
  /// A grid lays out every row to know its columns. A long table knows them before and draws what is near the screen.
  private var isLong: Bool { count > KitSize.manyRows && !isPicture }
  private var columns: [Column] { spans.map(\.column) }

  var body: some View {
    if isLong {
      VStack(alignment: .leading, spacing: 0) {
        line(of: longHeads)
        LazyVStack(alignment: .leading, spacing: 0) { rows }
        total
      }
    } else {
      Grid(alignment: .topTrailing, horizontalSpacing: KitSpace.row, verticalSpacing: 0) {
        GridRow {
          Color.clear.frame(width: 0, height: 0).gridColumnAlignment(.leading)
          ForEach(columns, id: \.key) { head($0) }
        }
        rows
        total
      }
    }
  }

  /// The cells of one row.
  @ViewBuilder private func line(of cells: some View) -> some View {
    if isLong {
      HStack(alignment: .top, spacing: KitSpace.row) { cells }
    } else {
      GridRow { cells }
    }
  }

  private func head(_ column: Column) -> some View {
    Text(verbatim: words.head(column)).letters(.columnTitle).foregroundStyle(Tint.text2)
      .lineLimit(1).fixedSize().padding(.bottom, Space.tight)
  }

  /// Under each head stand the longest words of its column, unseen, and make it as wide as the column is.
  @ViewBuilder private var longHeads: some View {
    Color.clear.frame(maxWidth: .infinity, maxHeight: 0)
      .frame(idealWidth: KitSize.tableName)
    ForEach(spans, id: \.column.key) { span in
      let isTotal = span.column == words.total
      VStack(alignment: .trailing, spacing: 0) {
        head(span.column)
        ZStack {
          ForEach(span.longest, id: \.self) { longest in
            Text(verbatim: longest).letters(isTotal ? .cellTotal : .cellNumber).lineLimit(1)
          }
          if let sum = words.sum(span.column) {
            Text(verbatim: sum).letters(.cellTotal).lineLimit(1)
          }
        }
        .fixedSize().frame(height: 0).hidden().accessibilityHidden(true)
      }
      .onGeometryChange(for: CGFloat.self, of: \.size.width) { widths[span.column.key] = $0 }
    }
  }

  @ViewBuilder private var rows: some View {
    ForEach(Array(words.groups.enumerated()), id: \.offset) { place, group in
      if let name = group.name {
        heading(name, group.count)
          .padding(.top, place == 0 ? KitSpace.firstGroup : Space.l).padding(.bottom, Space.xs)
          .frame(maxWidth: .infinity, alignment: .leading)
          .gridCellColumns(columns.count + 1).gridCellAnchor(.leading)
          .accessibilityAddTraits(.isHeader)
      }
      ForEach(Array(group.rows.enumerated()), id: \.offset) { index, row in
        if index > 0 || group.name == nil { hairline }
        drawn(row.row)
      }
    }
  }

  @ViewBuilder private var total: some View {
    if columns.contains(where: { words.sum($0) != nil }) {
      hairline
      line(
        of: Group {
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: KitWords.total).letters(.cellTitle).foregroundStyle(Tint.ink)
            if let missing = words.notKnown {
              Text(verbatim: missing).letters(.cellNote).foregroundStyle(Tint.text2)
            }
          }
          // Under the names, or, where these stand in groups, under the names of the groups.
          .padding(.leading, words.groups.contains { $0.name != nil } ? 0 : Space.m)
          .frame(maxWidth: isLong ? .infinity : nil, alignment: .leading)
          .gridColumnAlignment(.leading)
          ForEach(columns, id: \.key) { column in
            Text(verbatim: words.sum(column) ?? "").letters(.cellTotal).foregroundStyle(Tint.ink)
              .accessibilityLabel(Text(verbatim: words.spoken(column, words.sum(column))))
              .frame(width: widths[column.key], alignment: .trailing)
          }
        }
      )
      .padding(.vertical, edge)
    }
  }

  private func heading(_ name: String, _ count: Int) -> some View {
    let count = Text(verbatim: "· \(count)").fontWeight(.regular).foregroundStyle(Tint.text2)
    return Text("\(Text(verbatim: name)) \(count)").letters(.groupTitle).foregroundStyle(Tint.ink)
  }

  private var edge: CGFloat { isTight ? Space.tight : Space.m }

  private var hairline: some View {
    Rectangle().fill(Tint.hairline).frame(height: Size.line).gridCellColumns(columns.count + 1)
      .gridCellUnsizedAxes(.horizontal)
  }

  private func drawn(_ row: TableRow) -> some View {
    let action = model.action(row.action)
    return line(of: cells(row, action))
      .padding(.vertical, edge)
      .contentShape(.rect)
      // The mouse opens it anywhere on the row.
      .onTapGesture { if let action { tap(action, row: row.id) } }
  }

  @ViewBuilder private func cells(_ row: TableRow, _ action: Action?) -> some View {
    Group {
      if let action {
        // The name is the button of the row, for the keyboard and for VoiceOver.
        Button {
          tap(action, row: row.id)
        } label: {
          named(row, opens: true)
        }
        .buttonStyle(RowStyle()).accessibilityHint(Text(verbatim: action.label))
        .accessibilityIdentifier("kit.row.\(row.id ?? words.title(row))")
        .target()
      } else {
        named(row, opens: false)
      }
    }
    .padding(.leading, Space.m)
    ForEach(columns, id: \.key) { column in
      let cell = words.both(row, column)
      // A total has nothing to say in a column that cannot be added up.
      Text(verbatim: cell.seen ?? (row.isTotal == true ? "" : "\u{2013}"))
        .letters(column == words.total || row.isTotal == true ? .cellTotal : .cellNumber)
        .foregroundStyle(Tint.ink)
        .lineLimit(1).fixedSize()
        .accessibilityLabel(Text(verbatim: words.spoken(column, cell.said)))
        .frame(width: widths[column.key], alignment: .trailing)
    }
  }

  private func named(_ row: TableRow, opens: Bool) -> some View {
    name(row, opens: opens)
      .frame(
        idealWidth: isMeasured ? KitSize.tableName : nil, maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func name(_ row: TableRow, opens: Bool) -> some View {
    let facts =
      ([words.lack(row)] + words.facts(of: row).map { words.fact(row, $0) } + [words.read(row)])
      .compactMap(\.self).joined(separator: " · ")
    let below = VStack(alignment: .leading, spacing: 0) {
      titled(row, opens: opens)
      if !facts.isEmpty {
        Text(verbatim: facts.begun).letters(.cellNote).foregroundStyle(Tint.text2).wraps()
      }
    }
    if isTight, !facts.isEmpty {
      // Beside the name where the line holds both whole, else under it.
      ViewThatFits(in: .horizontal) {
        HStack(alignment: .firstTextBaseline, spacing: KitSpace.sign) {
          // Whole, or a stack would offer each of the two only half of the line.
          titled(row, opens: opens).fixedSize()
          // It goes on from the name: "Larkwing, on points via Porto".
          Text(verbatim: facts).letters(.cellNumber).foregroundStyle(Tint.text2).fixedSize()
        }
        .lineLimit(1)
        below
      }
    } else {
      below
    }
  }

  @ViewBuilder private func titled(_ row: TableRow, opens: Bool) -> some View {
    if let tag = row.tag ?? (words.isPick(row) ? KitWords.pick : nil) {
      Beside(gap: KitSpace.tag) {
        title(row, opens: opens)
        Tag(tag)
      }
    } else {
      title(row, opens: opens)
    }
  }

  private func title(_ row: TableRow, opens: Bool) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: KitSpace.arrow) {
      Text(verbatim: words.title(row)).letters(.cellTitle).foregroundStyle(Tint.ink).wraps()
      if opens {
        Image(systemName: "chevron.right").font(KitSymbol.chevron).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
      }
    }
  }
}
