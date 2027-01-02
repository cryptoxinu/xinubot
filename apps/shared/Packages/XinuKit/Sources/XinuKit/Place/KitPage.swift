import Look
import SwiftUI
import XinuProtocol

/// Gives the header over a page the moment that the view was read, in the words of the head of its card.
public struct KitRead<Content: View>: View {
  private let model: KitModel
  private let content: (String?) -> Content

  public init(_ model: KitModel, @ViewBuilder content: @escaping (String?) -> Content) {
    self.model = model
    self.content = content
  }

  public var body: some View {
    WithClock { clock in content(model.view.asOf.map { KitWords.asOf(clock.read($0)) }) }
  }
}

/// A view as a page of its own: one column on the phone, two where the window is wide enough.
public struct KitPage: View {
  private let model: KitModel
  private let bot: BotFace
  private let act: @MainActor @Sendable (KitOutgoing) -> Void
  @Environment(\.dynamicTypeSize) private var size
  @State private var showsRest = false

  public init(
    _ model: KitModel, bot: BotFace, act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) {
    self.model = model
    self.bot = bot
    self.act = act
  }

  public var body: some View {
    let isSimple = model.view.simple == true && Compose(model).hasRest
    let compose = Compose(model, isShort: isSimple && !showsRest)
    KitContent(compose: compose) {
      VStack(alignment: .leading, spacing: gap) {
        if let free = model.view.free {
          PageCanvas(page: free, model: model, bot: bot, act: act).id(free.digest)
        }
        if let sketch = model.view.sketch { EditableDrawing(items: sketch, model: model) }
        WithRest(isThere: isSimple, isOpen: $showsRest) { parts(compose) }
      }
    }
    .environment(\.kitForm, .page)
    .kitScreen(model, bot: bot, act: act)
  }

  @ViewBuilder private func parts(_ compose: Compose) -> some View {
    if size.isAccessibilitySize || Size.target == Size.touch {
      one(compose)
    } else if !compose.fillsTwo {
      // In the middle, as the talk is.
      one(compose).frame(maxWidth: KitSize.oneColumn).frame(maxWidth: .infinity)
    } else {
      ViewThatFits(in: .horizontal) {
        two(compose)
          .frame(minWidth: KitSize.pageWide, idealWidth: KitSize.pageWide, maxWidth: .infinity)
        one(compose)
      }
    }
  }

  private var gap: CGFloat { Size.target == Size.touch ? KitSpace.page : KitSpace.macPage }

  private func one(_ compose: Compose) -> some View {
    let top = compose.top
    let last = noteAfter(top, compose)
    return VStack(alignment: .leading, spacing: gap) {
      ForEach(Array(top.enumerated()), id: \.offset) { place, block in
        BlockView(block: block).environment(\.kitLeads, block.id == compose.lead?.id)
        if place == last { FixedNotes() }
      }
      FootLines()
      KitFoot(actions: compose.pageFoot)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  /// What is always said stands under the first chart, or under the lead.
  private func noteAfter(_ top: [Block], _ compose: Compose) -> Int {
    top.firstIndex { if case .chart = $0 { true } else { false } }
      ?? top.firstIndex { $0.id == compose.lead?.id } ?? top.count - 1
  }

  private func two(_ compose: Compose) -> some View {
    let columns = compose.columns
    return HStack(alignment: .top, spacing: KitSpace.columns) {
      VStack(alignment: .leading, spacing: gap) {
        each(columns.first, compose)
        FixedNotes()
      }
      .frame(width: columns.isEven ? nil : KitSize.firstColumn, alignment: .leading)
      .frame(maxWidth: columns.isEven ? .infinity : nil, alignment: .leading)
      VStack(alignment: .leading, spacing: gap) {
        each(columns.second, compose)
        FootLines()
        KitFoot(actions: compose.pageFoot)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func each(_ blocks: [Block], _ compose: Compose) -> some View {
    ForEach(blocks, id: \.id) { block in
      BlockView(block: block).environment(\.kitLeads, block.id == compose.lead?.id)
    }
  }
}

/// The parts of a page, and where the owner made it simpler the way to the rest of it. How much that is is not said: not
/// to see it each time was the point.
private struct WithRest<Parts: View>: View {
  let isThere: Bool
  @Binding var isOpen: Bool
  @ViewBuilder let parts: Parts
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if isThere {
      VStack(spacing: KitSpace.page) {
        parts
        Pill(.pale, size: .small, id: "kit.rest") {
          withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isOpen.toggle() }
        } words: {
          Text(verbatim: isOpen ? KitWords.less : KitWords.theRest)
        }
      }
    } else {
      parts
    }
  }
}

/// A view beside the talk on the Mac.
public struct KitPanel: View {
  private let model: KitModel
  private let bot: BotFace
  private let act: @MainActor @Sendable (KitOutgoing) -> Void
  @State private var showsRest = false

  public init(
    _ model: KitModel, bot: BotFace, act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) {
    self.model = model
    self.bot = bot
    self.act = act
  }

  public var body: some View {
    let isSimple = model.view.simple == true && Compose(model).hasRest
    let compose = Compose(model, isShort: isSimple && !showsRest)
    let columns = compose.panel
    KitContent(compose: compose) {
      WithRest(isThere: isSimple, isOpen: $showsRest) { parts(compose, columns) }
    }
    .environment(\.kitForm, .panel)
    .kitScreen(model, bot: bot, act: act)
  }

  private func parts(_ compose: Compose, _ columns: Compose.Columns) -> some View {
    VStack(alignment: .leading, spacing: KitSpace.panel) {
      each(columns.wide, compose)
      if !columns.first.isEmpty {
        HStack(alignment: .top, spacing: KitSpace.panelColumns) {
          VStack(alignment: .leading, spacing: KitSpace.edgeTop) { each(columns.first, compose) }
            .frame(width: KitSize.panelFirstColumn, alignment: .leading)
          VStack(alignment: .leading, spacing: KitSpace.edgeTop) { each(columns.second, compose) }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
      }
      FixedNotes()
      FootLines()
      KitFoot(actions: compose.pageFoot)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }

  private func each(_ blocks: [Block], _ compose: Compose) -> some View {
    ForEach(blocks, id: \.id) { block in
      BlockView(block: block).environment(\.kitLeads, block.id == compose.lead?.id)
    }
  }
}
