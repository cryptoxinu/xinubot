import Look
import SwiftUI
import XinuProtocol

/// One part of a view. What it looks like is decided by its kind and its place, never by what a bot sent.
struct BlockView: View {
  let block: Block
  @Environment(\.kitBot) private var bot

  var body: some View {
    switch block {
    case .text(let block): TextBlock(block: block)
    case .stat(let block): Settled { StatView(block: block) }
    case .chart(let block): Settled { ChartGroup(block: block) }
    case .list(let block): Settled { ListView(block: block) }
    case .table(let block): Settled { TableView(block: block) }
    case .timeline(let block): Settled { TimelineRail(block: block) }
    case .calendar(let block): Settled { CalendarView(block: block) }
    case .media(let block): Settled { MediaView(block: block) }
    case .choice(let block): ChoiceView(block: block)
    case .slider(let block): SliderView(block: block)
    case .stepper(let block): StepperView(block: block)
    case .picker(let block): PickerView(block: block)
    case .field(let block): FieldView(block: block)
    case .tabs(let block): Settled { TabsView(block: block) }
    case .strip(let block): StripView(block: block)
    case .button(let block): ButtonView(block: block)
    case .section(let block): Settled { SectionView(block: block) }
    case .columns(let block): Settled { ColumnsView(block: block) }
    case .leftOut(let block): LeftOutView(block: block)
    case .map(let block): Settled { MapBlockView(block: block) }
    case .board(let block): Settled { BoardView(block: block) }
    case .tree(let block): Settled { TreeView(block: block) }
    case .drawing(let block): Settled { DrawingView(block: block) }
    case .timer(let block): TimerView(block: block)
    // It reaches no screen: the model has made a list of its words.
    case .unknown: EmptyView()
    }
  }
}

/// A chart under its heading.
private struct ChartGroup: View {
  let block: ChartBlock
  @Environment(KitModel.self) private var model

  var body: some View {
    WithClock { clock in
      KitGroup(title: block.title, aside: block.aside?.amount(clock, in: model.view)) {
        if (block.x ?? []).isEmpty { NothingLine(hasRows: false) } else { ChartView(block: block) }
      }
    }
  }
}

/// Parts under one heading. An entry that is there already is one line until its owner opens it.
struct SectionView: View {
  let block: SectionBlock
  @Environment(KitModel.self) private var model

  var body: some View {
    WithClock { clock in
      KitGroup(
        title: block.title, aside: block.aside?.amount(clock, in: model.view),
        action: model.action(block.action)
      ) {
        if let entry = model.entry(block, clock), !model.openForms.contains(block.id) {
          EntryLine(words: entry) { model.edit(block.id) }
        } else {
          VStack(alignment: .leading, spacing: KitSpace.card) {
            ForEach(Array(model.blocks(block.blocks).enumerated()), id: \.offset) { _, block in
              BlockView(block: block)
            }
          }
        }
      }
    }
  }
}

/// "6 of 10 · Short night, Stress", and the way to its fields.
private struct EntryLine: View {
  let words: String
  let edit: () -> Void

  var body: some View {
    Button(action: edit) {
      Sides(gap: KitSpace.row) {
        Text(verbatim: words).letters(.text).foregroundStyle(Tint.ink)
          .multilineTextAlignment(.leading).wraps()
          .frame(maxWidth: .infinity, alignment: .leading)
      } note: {
        HStack(spacing: Space.xs) {
          Image(systemName: "pencil").font(KitSymbol.word).accessibilityHidden(true)
          Text(verbatim: KitWords.edit).letters(.word)
        }
        .foregroundStyle(Tint.ink).whole()
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityIdentifier("kit.edit")
    .target()
  }
}

/// Two or three blocks side by side, and below each other at the largest text sizes.
struct ColumnsView: View {
  let block: ColumnsBlock
  @Environment(KitModel.self) private var model
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let blocks = model.blocks(block.blocks)
    if size.isAccessibilitySize {
      VStack(alignment: .leading, spacing: KitSpace.card) { each(blocks) }
    } else {
      EvenColumns(gap: KitSpace.stats) { each(blocks) }.environment(\.kitBeside, true)
    }
  }

  private func each(_ blocks: [Block]) -> some View {
    ForEach(Array(blocks.enumerated()), id: \.offset) { _, block in
      BlockView(block: block).frame(maxWidth: .infinity, alignment: .topLeading)
    }
  }
}

/// Columns of one width; of their own widths where one needs more; below each other where all need too much.
struct EvenColumns: Layout {
  let gap: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let width = proposal.width ?? subviews.map { $0.sizeThatFits(.unspecified).width }.reduce(0, +)
    let heights = places(width, subviews).map(\.maxY)
    return CGSize(width: width, height: heights.max() ?? 0)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    for (view, place) in Swift.zip(subviews, places(bounds.width, subviews)) {
      view.place(
        at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY),
        proposal: ProposedViewSize(width: place.width, height: nil))
    }
  }

  private func places(_ width: CGFloat, _ subviews: Subviews) -> [CGRect] {
    let least = subviews.map { $0.sizeThatFits(ProposedViewSize(width: 0, height: nil)).width }
    let widths = Self.widths(least, in: width, gap: gap)
    var next = CGPoint.zero
    return subviews.enumerated().map { place, view in
      let own = widths?[place] ?? width
      let height = view.sizeThatFits(ProposedViewSize(width: own, height: nil)).height
      defer { if widths == nil { next.y += height + gap } else { next.x += own + gap } }
      return CGRect(origin: next, size: CGSize(width: own, height: height))
    }
  }

  /// Nothing where they do not stand side by side.
  static func widths(_ least: [CGFloat], in width: CGFloat, gap: CGFloat) -> [CGFloat]? {
    let count = CGFloat(least.count)
    let free = width - gap * (count - 1)
    if least.allSatisfy({ $0 <= free / count }) { return least.map { _ in free / count } }
    let over = free - least.reduce(0, +)
    return over >= 0 ? least.map { $0 + over / count } : nil
  }
}

struct ButtonView: View {
  let block: ButtonBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form

  var body: some View {
    if let action = model.action(block.action) {
      if action.role == .quiet {
        KitWord(action: action)
      } else {
        let isWide = Size.target == Size.touch && form == .page
        KitPill(action: action, size: isWide ? .large : .regular)
          .frame(maxWidth: .infinity, alignment: .trailing)
      }
    }
  }
}

/// A part that was not shown. The words are the kit's own: what a check found is for the bot and never for a screen.
struct LeftOutView: View {
  let block: LeftOutBlock
  @Environment(\.kitBot) private var bot

  var body: some View {
    KitNote(symbol: "exclamationmark.triangle") {
      let checking = Text(verbatim: KitWords.isChecking(bot.name))
        .fontWeight(.medium).foregroundStyle(Tint.ink)
      switch block.why {
      case .notYet: Text(verbatim: block.text)
      default: Text("\(Text(verbatim: what))\n\(checking)")
      }
    }
  }

  /// The sentence of the host without the half that the kit says on a line of its own.
  private var what: String {
    let last = KitWords.isChecking(bot.name)
    guard block.text.hasSuffix(last) else { return block.text }
    return block.text.dropLast(last.count).trimmingCharacters(in: .whitespaces)
  }
}
