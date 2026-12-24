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
        sort: model.ruling[Rules.key(block.id, .sort)]?.text, totals: model.totals(of: block))
      let isTable = Size.target == Size.pointer && form != .card && !size.isAccessibilitySize
      let shared = isTable ? nil : said(words).word
      KitGroup(
        title: block.title, aside: block.aside?.amount(clock) ?? shared,
        action: model.action(block.action)
      ) {
        VStack(alignment: .leading, spacing: isTable ? KitSpace.macPage : 0) {
          if words.groups.isEmpty, words.notes.isEmpty {
            NothingLine(hasRows: !block.rows.isEmpty)
          } else if isTable, words.width <= KitSize.twoColumns {
            TableGrid(words: words)
          } else if isTable {
            // Columns that do not fit side by side become facts of rows. None is cut.
            ViewThatFits(in: .horizontal) {
              TableGrid(words: words, isMeasured: true)
              rows(words)
            }
          } else {
            rows(words)
          }
          if !words.notes.isEmpty {
            VStack(spacing: 0) {
              ForEach(Array(words.notes.enumerated()), id: \.offset) {
                RowView(row: words.note($1))
              }
            }
          }
        }
      }
    }
  }

  /// The rows of each group. A word under every number says itself once in the heading, where that has room for it.
  private func said(_ words: TableWords) -> (rows: [[ListRowWords]], word: String?) {
    let rows = words.groups.map { group in
      group.rows.map {
        words.row($0.row, number: words.hasScore ? $0.number : nil, isNarrow: form == .card)
      }
    }
    let hasRoom =
      block.title != nil && block.aside == nil && block.action == nil
      && words.groups.allSatisfy { $0.name == nil }
    return hasRoom ? ListRowWords.saidOnce(rows) : (rows, nil)
  }

  private func rows(_ words: TableWords) -> some View {
    let all = said(words).rows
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
    ForEach(Array(rows.enumerated()), id: \.offset) { RowView(row: $1) }
    if let more = group.more ?? (isLast ? block.more : nil) {
      MoreLine(words: more, indent: words.hasScore ? KitSize.rowNumber + KitSpace.row : 0)
    }
    if isLast, let foot = words.foot(isNarrow: form == .card) { RowView(row: foot) }
  }
}

/// The table of the Mac: hairlines between rows, numbers under each other, the total in bold.
private struct TableGrid: View {
  let words: TableWords
  /// Asked whether it fits, it names the room that a name needs, and not the whole length of the longest.
  var isMeasured = false
  @Environment(KitModel.self) private var model
  @Environment(\.kitTap) private var tap
  @Environment(\.kitForm) private var form

  /// With many rows, or beside the talk, the facts stand on the line of the name.
  private var isTight: Bool { form == .panel || words.block.rows.count > 8 }

  var body: some View {
    let columns = words.numbers
    Grid(alignment: .topTrailing, horizontalSpacing: KitSpace.row, verticalSpacing: 0) {
      GridRow {
        Color.clear.frame(width: 0, height: 0).gridColumnAlignment(.leading)
        ForEach(columns, id: \.key) { column in
          Text(verbatim: words.head(column)).letters(.columnTitle).foregroundStyle(Tint.text2)
            .lineLimit(1).fixedSize().padding(.bottom, Space.tight)
        }
      }
      ForEach(Array(words.groups.enumerated()), id: \.offset) { place, group in
        if let name = group.name {
          heading(name, group.count)
            .padding(.top, place == 0 ? KitSpace.firstGroup : Space.l).padding(.bottom, Space.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .gridCellColumns(columns.count + 1).gridCellAnchor(.leading)
            .accessibilityAddTraits(.isHeader)
        }
        ForEach(Array(group.rows.enumerated()), id: \.offset) { index, row in
          if index > 0 || group.name == nil { line(columns.count + 1) }
          drawn(row.row, columns)
        }
      }
      if columns.contains(where: { words.sum($0) != nil }) {
        line(columns.count + 1)
        GridRow {
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: KitWords.total).letters(.cellTitle).foregroundStyle(Tint.ink)
            if let missing = words.notKnown {
              Text(verbatim: missing).letters(.cellNote).foregroundStyle(Tint.text2)
            }
          }
          .gridColumnAlignment(.leading)
          ForEach(columns, id: \.key) { column in
            Text(verbatim: words.sum(column) ?? "").letters(.cellTotal).foregroundStyle(Tint.ink)
              .accessibilityLabel(Text(verbatim: words.spoken(column, words.sum(column))))
          }
        }
        .padding(.vertical, edge)
      }
    }
  }

  private func heading(_ name: String, _ count: Int) -> some View {
    let count = Text(verbatim: "· \(count)").fontWeight(.regular).foregroundStyle(Tint.text2)
    return Text("\(Text(verbatim: name)) \(count)").letters(.groupTitle).foregroundStyle(Tint.ink)
  }

  private var edge: CGFloat { isTight ? Space.tight : Space.m }

  private func line(_ columns: Int) -> some View {
    Rectangle().fill(Tint.hairline).frame(height: Size.line).gridCellColumns(columns)
      .gridCellUnsizedAxes(.horizontal)
  }

  private func drawn(_ row: TableRow, _ columns: [Column]) -> some View {
    let action = model.action(row.action)
    return GridRow {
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
        let isTotal = column == words.total
        let cell = words.cell(row, column, withUnit: false)
        Text(verbatim: cell ?? "\u{2013}")
          .letters(isTotal ? .cellTotal : .cellNumber).foregroundStyle(Tint.ink)
          .lineLimit(1).fixedSize()
          .accessibilityLabel(
            Text(verbatim: words.spoken(column, words.cell(row, column, withUnit: true))))
      }
    }
    .padding(.vertical, edge)
    .contentShape(.rect)
    // The mouse opens it anywhere on the row.
    .onTapGesture { if let action { tap(action, row: row.id) } }
  }

  private func named(_ row: TableRow, opens: Bool) -> some View {
    name(row, opens: opens)
      .frame(
        idealWidth: isMeasured ? KitSize.tableName : nil, maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder private func name(_ row: TableRow, opens: Bool) -> some View {
    let facts = words.facts.compactMap { words.fact(row, $0) }.joined(separator: " · ")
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

  private func titled(_ row: TableRow, opens: Bool) -> some View {
    Beside(gap: KitSpace.tag) {
      HStack(alignment: .firstTextBaseline, spacing: KitSpace.arrow) {
        Text(verbatim: words.title(row)).letters(.cellTitle).foregroundStyle(Tint.ink).wraps()
        if opens {
          Image(systemName: "chevron.right").font(KitSymbol.chevron).foregroundStyle(Tint.text2)
            .accessibilityHidden(true)
        }
      }
      if let tag = row.tag ?? (words.isPick(row) ? KitWords.pick : nil) { Tag(tag) }
    }
  }
}
