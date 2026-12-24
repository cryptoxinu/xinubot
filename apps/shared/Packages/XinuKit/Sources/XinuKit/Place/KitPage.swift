import Look
import SwiftUI
import XinuProtocol

import struct Look.BotLook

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
  private let bot: BotLook
  private let act: @MainActor @Sendable (KitOutgoing) -> Void
  @Environment(\.dynamicTypeSize) private var size

  public init(
    _ model: KitModel, bot: BotLook, act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) {
    self.model = model
    self.bot = bot
    self.act = act
  }

  public var body: some View {
    let compose = Compose(model)
    KitContent(compose: compose) {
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
    .environment(\.kitForm, .page)
    .kitScreen(model, bot: bot, act: act)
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

/// A view beside the talk on the Mac.
public struct KitPanel: View {
  private let model: KitModel
  private let bot: BotLook
  private let act: @MainActor @Sendable (KitOutgoing) -> Void

  public init(
    _ model: KitModel, bot: BotLook, act: @escaping @MainActor @Sendable (KitOutgoing) -> Void
  ) {
    self.model = model
    self.bot = bot
    self.act = act
  }

  public var body: some View {
    let compose = Compose(model)
    let columns = compose.panel
    KitContent(compose: compose) {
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
    .environment(\.kitForm, .panel)
    .kitScreen(model, bot: bot, act: act)
  }

  private func each(_ blocks: [Block], _ compose: Compose) -> some View {
    ForEach(blocks, id: \.id) { block in
      BlockView(block: block).environment(\.kitLeads, block.id == compose.lead?.id)
    }
  }
}
