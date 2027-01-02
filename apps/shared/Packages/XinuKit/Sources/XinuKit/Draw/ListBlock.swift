import Look
import SwiftUI
import XinuProtocol

/// Things in rows, in groups where the rows name one.
struct ListView: View {
  let block: ListBlock
  var tree: TreeBlock?
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.kitLeads) private var leads
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    WithClock { clock in
      let parts = model.parts(of: .list(block), in: form, clock)
      let drawn = first(parts)
      let title = drawn == nil ? block.title : nil
      let all = parts.map { $0.rows.map { words(block.rows[$0.index], $0.number, clock) } }
      // Over the rows at the right; in the largest letters nothing stands at the right.
      let canSay =
        drawn == nil ? title != nil && block.action == nil : !size.isAccessibilitySize
      let (rows, word) = canSay ? ListRowWords.saidOnce(all) : (all, nil)
      let swaps = tree.map { TreeSwaps($0, rows: rows) }
      VStack(alignment: .leading, spacing: KitSpace.stats) {
        if let drawn { DrawnFirst(label: block.title, name: drawn, note: word) }
        KitGroup(
          title: title,
          aside: drawn == nil
            ? block.asideWords(word, parts, clock, in: model.view)
            : block.aside?.amount(clock, in: model.view),
          action: model.action(block.action)
        ) {
          RowStack(count: rows.map(\.count).reduce(0, +)) {
            let unshown = model.unshown(.list(block))
            if unshown == nil, parts.allSatisfy(\.rows.isEmpty) {
              NothingLine(hasRows: !block.rows.isEmpty)
            }
            ForEach(Array(parts.enumerated()), id: \.offset) { place, part in
              if let name = part.name {
                Heading(title: name, aside: "\(part.count)")
                  .padding(.top, place == 0 ? 0 : KitSpace.card)
                  .padding(.bottom, KitSpace.heading)
              }
              let ends =
                rows[place].contains { $0.spark != nil } ? ListRowWords.Ends(rows[place]) : nil
              let above = rows[place].count - part.rowsBelowMore
              ForEach(Array(rows[place].prefix(above).enumerated()), id: \.offset) {
                line($1, ends: ends, swaps: swaps, clock: clock)
              }
              if let more = part.more ?? (place == parts.count - 1 ? block.more : nil) {
                MoreLine(words: more, indent: moreIndent)
              }
              ForEach(Array(rows[place].dropFirst(above).enumerated()), id: \.offset) {
                line($1, ends: ends, swaps: swaps, clock: clock)
              }
            }
            if let unshown { NothingLine(unshown).padding(.top, Space.xs) }
          }
        }
      }
    }
  }

  @ViewBuilder private func line(
    _ row: ListRowWords, ends: ListRowWords.Ends?, swaps: TreeSwaps?, clock: Clock
  ) -> some View {
    let line = RowView(row: row, ends: ends, wrapsDetail: form != .card && isOpinion)
    if let swaps, let place = swaps.place(of: row) {
      let menu = WordMenu(id: "kit.swap.\(block.id).\(place)") {
        swaps.buttons(place, in: model, reduceMotion: reduceMotion)
      } words: {
        HStack(spacing: KitSpace.row) {
          line.multilineTextAlignment(.leading)
          Image(systemName: "chevron.down").font(KitSymbol.chevron).accessibilityHidden(true)
        }
      }
      .accessibilityLabel(Text(verbatim: row.spoken(clock)))
      // The closed menu itself offers each swap, on the same element that speaks the row.
      swaps.others(place).reduce(menu) { menu, other in
        menu.accessibilityAction(named: Text(verbatim: swaps.actionName(other))) {
          swaps.swap(place, other, in: model, reduceMotion: reduceMotion)
        }
      }
    } else {
      line
    }
  }

  /// The two answers and, when available, their comparison in daemon/src/second-opinion/card.ts.
  private var isOpinion: Bool {
    (block.id == "both" || block.id == "between") && model.view.lead == "both"
      && model.view.title == "Second opinion"
  }

  /// Who stands first in an order that is drawn anew by a tap: where such a list leads, that is what it says.
  private func first(_ parts: [KitPart]) -> String? {
    guard leads, block.lead == .number, parts.count == 1, block.rows.count > 1,
      let first = parts[0].rows.first(where: { block.rows[$0.index].isTotal != true }),
      model.view.actions?.contains(where: {
        $0.does.onDevice?.op == .shuffle && $0.does.onDevice?.block == block.id
      }) == true
    else { return nil }
    return block.rows[first.index].title
  }

  private func words(_ row: ListRow, _ number: Int, _ clock: Clock) -> ListRowWords {
    var words = ListRowWords(row, in: block, number: number, clock, view: model.view)
    words.isWaiting = row.id.map(model.waiting.contains) ?? false
    return words
  }

  /// Under the titles of the rows above it.
  private var moreIndent: CGFloat {
    switch block.lead {
    case .letters, .emoji, .picture: KitSize.rowLead + KitSpace.row
    case .time: KitSize.rowTime + KitSpace.row
    case .number: KitSize.rowNumber + KitSpace.row
    case .tick, .state, .avatar: KitSize.rowMark + KitSpace.row
    case .unknown, nil: 0
    }
  }
}

extension ListBlock {
  /// What the bot counted and the word that all rows share, else how many stand after a filter.
  func asideWords(_ word: String?, _ parts: [KitPart], _ clock: Clock, in view: KitView? = nil)
    -> String?
  {
    let own = aside?.amount(clock, in: view)
    if let word, title?.localizedCaseInsensitiveContains(word) != true {
      return [word, own].compactMap(\.self).joined(separator: " · ")
    }
    if let own { return own }
    let isOne = rows.count { $0.isTotal != true } < 2
    return title == nil || isOne ? nil : "\(parts.map(\.count).reduce(0, +))"
  }

  /// "Seat 1 · Has the birthday": a row that stands out says why.
  func detail(_ row: ListRow) -> String? {
    [row.detail, row.pick == true ? means : nil].compactMap(\.self).nonEmpty?
      .joined(separator: " · ")
  }
}

/// The one that the draw fell on, as large as a number that leads.
private struct DrawnFirst: View {
  let label: String?
  let name: String
  /// What the numbers of the rows under it are.
  let note: String?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      if let label { Text(verbatim: label).letters(.small).foregroundStyle(Tint.text2).wraps() }
      Sides {
        Text(verbatim: name).letters(.lead).foregroundStyle(Tint.ink).wraps()
          .frame(maxWidth: .infinity, alignment: .leading)
      } note: {
        if let note {
          Text(verbatim: note).letters(.smallNumbers).foregroundStyle(Tint.text2).wraps()
        }
      }
      .padding(.top, KitSpace.leadLift)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
  }
}

/// A row as it is drawn, whether it came from a list, a table or a payload of an older card.
struct ListRowWords {
  enum Lead {
    case none
    case tick(Bool)
    case number(Int)
    case state(RowState)
    case time(String)
    case emoji(String)
    case letters(String, isRound: Bool)
    case picture(Sha256)
    case avatar
    case warning
  }

  /// The longest ends of a list, so that what stands before them is in one line down the rows.
  struct Ends {
    let end: String
    let note: String

    init(_ rows: [ListRowWords]) {
      end = rows.compactMap(\.end).max { $0.count < $1.count } ?? ""
      note = rows.compactMap(\.endNote).max { $0.count < $1.count } ?? ""
    }
  }

  var id: RowId?
  var title: String
  var detail: String?
  /// What the detail is made of, where whole parts of it can be left out of a card.
  var facts: [String] = []
  /// How many of the first facts are never left out and never cut: what a sum lacks.
  var kept = 0
  /// The detail is said in ink: a date that has passed, a person who is needed.
  var isUrgent = false
  var end: String?
  var endNote: String?
  /// The note, where it stands over the rows and not in them.
  var sharedNote: String?
  var spark: [Double]?
  var score: Double?
  var lead: Lead
  var tag: String?
  var isDone = false
  /// A total of other rows: nothing leads it, and what the rows are counted for leaves it out.
  var isTotal = false
  /// What failed or was not checked: as many lines as it takes.
  var isWarning = false
  var isWaiting = false
  var action: ViewActionId?

  /// Where a number would stand and nobody knows it.
  static let nothing = "\u{2013}"

  init(title: String, lead: Lead = .none) {
    self.title = title
    self.lead = lead
  }

  /// The head of the `view` says for all of it when it was read, and its columns have the names of what is missing.
  init(
    _ row: ListRow, in block: ListBlock, number: Int, _ clock: Clock, view: KitView? = nil
  ) {
    id = row.id
    title = row.title
    action = row.action
    tag = row.tag
    spark = row.spark
    isTotal = row.isTotal == true
    isDone = row.done == true && !isTotal
    isWarning = row.keep == true || row.state == .problem || row.state == .notChecked
    let gap = row.end?.notKnown(in: view)
    end = row.end?.bare(unit: block.unit, clock) ?? (gap == nil ? nil : Self.nothing)
    endNote = row.endNote?.amount(clock, in: view)
    // "6 games": a word of the bot stands under the number, the short sign of a unit beside it.
    if endNote == nil, let unit = block.unit, let number = row.end?.number, Self.isWord(unit) {
      (end, endNote) = (clock.number(number), unit)
    }
    endNote = [endNote, gap].compactMap(\.self).nonEmpty?.joined(separator: " · ")
    let at = row.at.map(clock.stamp)
    lead =
      switch isTotal ? nil : block.lead {
      case .tick: .tick(row.done == true)
      case .number: .number(number)
      case .state: .state(row.state ?? .next)
      case .time: .time(at.map(clock.short) ?? "")
      case .emoji: row.emoji.map { .emoji($0) } ?? .none
      case .letters:
        .letters(row.letters ?? String(row.title.prefix(1)), isRound: row.letters == nil)
      case .picture: row.picture.map { .picture($0) } ?? .none
      case .avatar: .avatar
      case .unknown, nil:
        isWarning ? .warning : isTotal ? .none : row.done.map { .tick($0) } ?? .none
      }
    detail = block.detail(row)
    if case .tick = lead, !isDone, let at, let date = at.date {
      let day = clock.calendar.startOfDay(for: clock.now)
      isUrgent = at.minute == nil ? date < day : date < clock.now
      if detail == nil {
        detail = isUrgent ? clock.wasDue(at) : clock.near(at)
      }
    }
    if row.state == .need { isUrgent = true }
    // Where nothing else says when it is, its date is not lost.
    if detail == nil, let at, block.lead != .time { detail = clock.near(at) }
    detail = [detail, clock.readApart(row.readAt, from: view?.asOf)].compactMap(\.self).nonEmpty?
      .joined(separator: " \u{b7} ")
  }

  /// A word that stands under the number of every row says itself once, over all of them.
  static func saidOnce(_ groups: [[ListRowWords]]) -> (rows: [[ListRowWords]], word: String?) {
    let all = groups.joined().filter { !$0.isTotal }
    guard all.count > 1, let word = all.first?.endNote, !word.contains(where: \.isNumber),
      all.allSatisfy({ $0.end != nil && $0.endNote == word })
    else { return (groups, nil) }
    let rows = groups.map { rows in
      rows.map { row in
        var row = row
        if row.endNote == word { (row.endNote, row.sharedNote) = (nil, word) }
        return row
      }
    }
    return (rows, word)
  }

  /// "May": a word at the end of a row is a remark. A figure, or the letter of a class, is what the row says.
  var endsInWord: Bool {
    guard endNote == nil, let end else { return false }
    return end.count > 2 && !end.contains(where: \.isNumber)
  }

  private static func isWord(_ unit: String) -> Bool {
    unit.count > 3 && unit.allSatisfy(\.isLowercase)
  }

  /// State before title, and never by colour alone.
  func spoken(_ clock: Clock) -> String {
    var parts: [String] = []
    switch lead {
    case .tick(let isOn): if isOn { parts.append(KitWords.state(.done)) }
    case .state(let state): parts.append(KitWords.state(state))
    case .number(let number): parts.append("\(number)")
    case .time(let time): parts.append(time)
    default: break
    }
    let end = end == Self.nothing ? KitWords.nothingKnown : end
    parts += [title, tag, detail, end, endNote ?? sharedNote].compactMap(\.self).filter {
      !$0.isEmpty
    }
    if let score { parts.append(clock.number(score)) }
    if isWaiting { parts.append(KitWords.waitingToSend) }
    return parts.joined(separator: ". ")
  }
}

struct RowView: View {
  let row: ListRowWords
  var ends: ListRowWords.Ends?
  var wrapsDetail = false
  @Environment(KitModel.self) private var model
  @Environment(\.kitTap) private var tap
  @Environment(\.kitForm) private var form
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let action = model.action(row.action)
    let isTick = if case .tick = row.lead { true } else { false }
    WithClock { clock in
      if let action, isTick || action.role == nil && !hasPill {
        Button {
          tap(action, row: row.id)
        } label: {
          line(nil)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(Text(verbatim: row.spoken(clock)))
        .accessibilityAddTraits(isTick && row.isDone ? .isSelected : [])
      } else {
        line(action).accessibilityElement(children: action == nil ? .ignore : .contain)
          .accessibilityAddTraits(action == nil ? .words : [])
          .accessibilityLabel(Text(verbatim: row.spoken(clock)))
      }
    }
  }

  private var hasPill: Bool { row.isWarning || row.isUrgent }

  private func line(_ action: Action?) -> some View {
    let isLargest = size.isAccessibilitySize
    return HStack(alignment: isLargest ? .top : .center, spacing: KitSpace.row) {
      if !(isLargest && isTime) { RowLead(lead: row.lead) }
      if isLargest {
        VStack(alignment: .leading, spacing: Space.xs) {
          if isTime { RowLead(lead: row.lead) }
          words
          if hasEnding { ending(.leading) }
          if let action { button(action) }
        }
        Spacer(minLength: 0)
      } else {
        Beside(gap: KitSpace.row, isOnLine: false) {
          words.frame(maxWidth: .infinity, alignment: .leading)
          if hasEnding { ending(.trailing) }
          if let action { button(action) }
        }
      }
    }
    .padding(.vertical, isTall ? KitSpace.rowEdge : KitSpace.rowEdgeSmall)
    .frame(minHeight: isTall ? KitSize.row : KitSize.rowSmall)
    .contentShape(.rect)
  }

  private var hasEnding: Bool {
    row.end != nil || row.endNote != nil || row.score != nil
      || (row.spark?.count ?? 0) > 1 && form != .card && !size.isAccessibilitySize
  }

  /// A time is as wide as a word, and stands over the title in the largest letters.
  private var isTime: Bool { if case .time = row.lead { true } else { false } }

  private var isTall: Bool {
    if case .tick = row.lead { return true }
    return row.score != nil && form != .card
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: 0) {
      Sides(gap: KitSpace.tag) {
        title
      } note: {
        if let tag = row.tag { Tag(tag) }
      }
      if row.isWaiting {
        HStack(spacing: KitSpace.sign) {
          Image(systemName: "wifi.slash").font(KitSymbol.small).accessibilityHidden(true)
          Text(verbatim: KitWords.waitingHere).letters(.small)
        }
        .foregroundStyle(Tint.text2)
      } else if row.facts.count > 1 || row.kept > 0, !size.isAccessibilitySize {
        FactLine(facts: row.facts, isCut: form == .card, kept: row.kept)
      } else if let detail = row.detail, row.isUrgent {
        Text(verbatim: detail).letters(.small).fontWeight(.semibold).foregroundStyle(Tint.ink)
          .wraps()
      } else if let detail = row.detail {
        let words = Text(verbatim: detail).letters(.small).foregroundStyle(Tint.text2)
        if row.isWarning || wrapsDetail { words.wraps() } else { words.cut() }
      }
    }
  }

  @ViewBuilder private var title: some View {
    let words = Text(verbatim: row.title).letters(isQuiet ? .rowTitleDone : .rowTitle)
      .foregroundStyle(isQuiet ? Tint.text2 : Tint.ink)
    if row.isWarning { words.wraps() } else { words.cut() }
  }

  private var isQuiet: Bool {
    if case .state(.next) = row.lead { return true }
    return row.isDone
  }

  @ViewBuilder private func button(_ action: Action) -> some View {
    if action.role == .quiet {
      KitWord(action: action, row: row.id)
    } else {
      KitPill(action: action, row: row.id, size: .small)
    }
  }

  @ViewBuilder private func ending(_ side: HorizontalAlignment) -> some View {
    if let spark = row.spark, spark.count > 1, form != .card, !size.isAccessibilitySize {
      if row.end == nil && row.endNote == nil && row.score == nil {
        Spark(values: spark)
      } else {
        // Where the number would have to break into lines, the small line beside it goes first.
        ViewThatFits(in: .horizontal) {
          HStack(spacing: KitSpace.row) {
            Spark(values: spark)
            figures(side)
          }
          figures(side)
        }
      }
    } else {
      figures(side)
    }
  }

  private func figures(_ side: HorizontalAlignment) -> some View {
    HStack(spacing: KitSpace.row) {
      if let score = row.score { Score(value: score) }
      if row.end != nil || row.endNote != nil {
        VStack(alignment: side, spacing: 0) {
          if let end = row.end {
            if row.endsInWord {
              Text(verbatim: end).letters(.rowEndNote).foregroundStyle(Tint.text2)
            } else {
              Figure(words: end).letters(.rowEnd).foregroundStyle(Tint.ink)
            }
          }
          if let note = row.endNote {
            Text(verbatim: note).letters(.rowEndNote).foregroundStyle(Tint.text2)
          }
          if let ends {
            Text(verbatim: ends.end).letters(.rowEnd).hidden().frame(height: 0)
            Text(verbatim: ends.note).letters(.rowEndNote).hidden().frame(height: 0)
          }
        }
        .multilineTextAlignment(side == .trailing ? .trailing : .leading).wraps()
      }
    }
  }
}

/// A number with its unit. "250,000.0" over "0 EUR" is read as another number, so in the largest letters the unit goes
/// below it, then the letters get smaller, and only what fits in none of these ways breaks.
struct Figure: View {
  let words: String
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    if size.isAccessibilitySize {
      ViewThatFits(in: .horizontal) {
        Text(verbatim: words)
        lines
        lines.dynamicTypeSize(...DynamicTypeSize.accessibility3)
        lines.dynamicTypeSize(...DynamicTypeSize.accessibility1)
        Text(verbatim: words)
      }
    } else {
      Text(verbatim: words)
    }
  }

  private var lines: some View {
    VStack(alignment: .leading, spacing: 0) {
      ForEach(Array(Self.parts(words).enumerated()), id: \.offset) { Text(verbatim: $1) }
    }
  }

  /// "250,000.00" and "EUR".
  static func parts(_ words: String) -> [String] {
    guard let gap = words.lastIndex(of: " "), words[..<gap].contains(where: \.isNumber) else {
      return [words]
    }
    return [String(words[..<gap]), String(words[words.index(after: gap)...])]
  }
}

/// Facts behind each other. None is ever cut in two: a card shows as many as it can hold, a page takes a second line.
/// The first ones that are `kept` stand on a card too, on as many lines as they take.
struct FactLine: View {
  let facts: [String]
  let isCut: Bool
  var kept = 0

  var body: some View {
    Group {
      if isCut {
        ViewThatFits(in: .horizontal) {
          ForEach((max(1, kept)...facts.count).reversed(), id: \.self) { count in
            Text(verbatim: facts.prefix(count).joined(separator: " · "))
              .lineLimit(count > kept ? 1 : nil)
              .fixedSize(horizontal: false, vertical: count <= kept)
          }
        }
      } else {
        let whole = facts.map { $0.replacing(" ", with: "\u{A0}") }
        Text(verbatim: whole.joined(separator: "\u{A0}· ")).wraps()
      }
    }
    .letters(.small).foregroundStyle(Tint.text2)
  }
}

/// A score of 100 with its meter. The meter gives way first; the number never does.
struct Score: View {
  let value: Double

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: Space.s) {
        Meter(share: value / 100).frame(width: KitSize.meterSmall)
        number
      }
      number
    }
  }

  private var number: some View {
    WithClock { clock in
      Text(verbatim: clock.number(value, decimals: 0)).letters(.rowEnd)
        .foregroundStyle(Tint.ink).fixedSize()
    }
    .frame(minWidth: KitSize.score, alignment: .trailing)
  }
}

struct Tag: View {
  let words: String
  init(_ words: String) { self.words = words }

  var body: some View {
    // The frame wraps too: one that has only a least height gives way to that height where room is short.
    Text(verbatim: words).letters(.tag).foregroundStyle(Tint.onInk).wraps()
      .padding(.horizontal, KitSpace.tag)
      .frame(minHeight: KitSize.tag).wraps().background(Tint.ink, in: .capsule)
  }
}

/// What stands at the front of a row.
struct RowLead: View {
  let lead: ListRowWords.Lead
  @Environment(\.kitBot) private var bot
  @Environment(\.dynamicTypeSize) private var size
  @ScaledMetric(relativeTo: .footnote) private var letter: CGFloat = 1

  /// The mark grows once, with the first of the largest letters.
  private var side: CGFloat { size.isAccessibilitySize ? KitSize.rowLeadLargest : KitSize.rowLead }

  var body: some View {
    drawn.accessibilityHidden(true)
  }

  @ViewBuilder private var drawn: some View {
    switch lead {
    case .none: EmptyView()
    case .tick(let isOn): TickMark(isOn: isOn)
    case .number(let number):
      Text(verbatim: "\(number)").letters(.rowTime).foregroundStyle(Tint.text2)
        .frame(minWidth: KitSize.rowNumber, alignment: .leading)
    case .state(let state): StateMark(state: state)
    case .time(let time):
      AtMost(width: KitSize.timeMost * max(letter, 1)) {
        Text(verbatim: time).letters(.rowTime).foregroundStyle(Tint.text2)
      }
      .frame(minWidth: KitSize.rowTime * max(letter, 1), alignment: .leading)
    case .emoji(let emoji):
      Text(verbatim: emoji).font(KitSymbol.emoji).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(width: side, height: side)
    case .letters(let letters, let isRound):
      Text(verbatim: letters).letters(isRound ? .letter : .letters).foregroundStyle(Tint.ink)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge).lineLimit(1).minimumScaleFactor(0.6)
        .frame(width: side, height: side)
        .background(
          Tint.fillSoft, in: .kit(isRound ? side / 2 : KitCorner.letters))
    case .picture(let blob):
      BlobPicture(blob: blob).frame(width: side, height: side)
        .clipShape(.kit(KitCorner.letters))
    case .avatar: Avatar(bot, size: KitSize.rowMark)
    case .warning:
      Image(systemName: "exclamationmark.triangle").font(KitSymbol.warning)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge).foregroundStyle(Tint.danger)
        .frame(width: Size.tileSmall, height: Size.tileSmall)
        .background(Tint.fillSoft, in: .kit(Corner.tileSmall))
    }
  }
}

struct TickMark: View {
  let isOn: Bool
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let side = size.isAccessibilitySize ? KitSize.tickLargest : KitSize.tick
    ZStack {
      if isOn {
        Circle().fill(Tint.ink)
        Image(systemName: "checkmark").font(KitSymbol.check).foregroundStyle(Tint.onInk)
          .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      } else {
        Circle().strokeBorder(Tint.faint, lineWidth: KitSize.ring)
      }
    }
    .frame(width: side, height: side)
  }
}

/// The bot at work in a mark. A mark has its own larger size, so the avatar does not grow in it a second time.
struct AtWork: View {
  let size: CGFloat
  @Environment(\.kitBot) private var bot

  var body: some View { Avatar(bot, state: .working, size: size).dynamicTypeSize(.large) }
}

/// Where a row stands: a check, the bot at work, a person who is needed, a warning, or a hollow dot.
struct StateMark: View {
  let state: RowState
  @Environment(\.kitBot) private var bot
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let tint = BotTint(bot.colour)
    let side = size.isAccessibilitySize ? KitSize.tickLargest : KitSize.rowMark
    ZStack {
      switch state {
      case .done:
        Circle().fill(tint.done)
        sign("checkmark", KitSymbol.checkSmall, tint.onDone)
      case .now: AtWork(size: side)
      case .need:
        Circle().fill(Tint.ink)
        sign("person", KitSymbol.small, Tint.onInk)
      case .problem, .notChecked:
        sign("exclamationmark.triangle", KitSymbol.warning, Tint.danger)
      case .next, .unknown:
        Circle().strokeBorder(Tint.faint, lineWidth: KitSize.ring)
          .frame(width: KitSize.hollow, height: KitSize.hollow)
      }
    }
    .frame(width: side, height: side)
  }

  private func sign(_ name: String, _ font: Font, _ colour: Color) -> some View {
    Image(systemName: name).font(font).foregroundStyle(colour)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }
}
