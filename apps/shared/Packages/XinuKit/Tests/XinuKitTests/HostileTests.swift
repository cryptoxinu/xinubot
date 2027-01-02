import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuKit

/// ST-260: whatever the host lets through, the kit draws without a crash and inside its frame.
@MainActor @Suite struct HostileTests {
  private nonisolated static let environment = ProcessInfo.processInfo.environment
  /// 2,000 views run always, 10,000 where they are asked for: `XINU_HOSTILE=10000 swift test --filter HostileTests`.
  private nonisolated static let count = environment["XINU_HOSTILE"].flatMap(Int.init) ?? 2000
  private nonisolated static let first = environment["XINU_HOSTILE_FROM"].flatMap(Int.init) ?? 0
  private nonisolated static let parts = 8

  @Test(arguments: 0..<parts) func oddViewsStayInTheirFrame(part: Int) throws {
    let isTouch = Size.target == Size.touch
    let now = Drawn.clock.stamp("2027-03-11T09:41").date ?? .now
    let sizes: [DynamicTypeSize] = [.xSmall, .large, .xxxLarge, .accessibility5]
    for seed in stride(from: Self.first + part, to: Self.first + Self.count, by: Self.parts) {
      let sent = OddViews.view(UInt64(seed))
      let model = KitModel(try Self.decoded(sent.first))
      let size = sizes[seed / Self.parts % sizes.count]
      let isCard = seed / Self.parts % 3 == 0
      let ends: [CGFloat] = isCard ? [280, 460] : isTouch ? [280, 400] : [440, 920]
      for width in ends { try check(model, seed, width, isCard, size, now) }
      Self.touch(model, seed)
      model.take(try Self.decoded(sent.second))
      try check(model, seed, ends[seed % 2], isCard, size, now)
    }
  }

  /// A picture is a whole number of points wide, so a text may take part of one more.
  private func check(
    _ model: KitModel, _ seed: Int, _ width: CGFloat, _ isCard: Bool, _ size: DynamicTypeSize,
    _ now: Date
  ) throws {
    let view = Group {
      if isCard {
        KitCard(model, bot: .app) { _ in }
      } else {
        KitPage(model, bot: .app) { _ in }
      }
    }
    let found = drawnSize(of: view.drawnStill(at: now), width: width, size: size)
    #expect(
      found.width <= width + 1 && found.height > 0 && found.height.isFinite,
      "\(wide(model, width, isCard, size, now)) view \(seed), revision \(model.view.rev), \(size), \(width) wide: \(found)"
    )
  }

  /// Which of its blocks is too wide by itself.
  private func wide(
    _ model: KitModel, _ width: CGFloat, _ isCard: Bool, _ size: DynamicTypeSize, _ now: Date
  ) -> [String] {
    model.view.blocks.filter { block in
      var view = model.view
      (view.blocks, view.lead) = ([block], nil)
      let alone = KitModel(view, state: model.state)
      let page = KitPage(alone, bot: .app) { _ in }.drawnStill(at: now)
      let card = KitCard(alone, bot: .app) { _ in }.drawnStill(at: now)
      let found =
        isCard
        ? drawnSize(of: card, width: width, size: size)
        : drawnSize(of: page, width: width, size: size)
      return found.width > width + 1
    }.map(\.id)
  }

  /// Something in every control, as a finger would leave it, and more than some of them can hold.
  private static func touch(_ model: KitModel, _ seed: Int) {
    for block in model.view.blocks {
      switch block {
      case .slider(let slider):
        model.set(slider.id, to: .number(seed % 2 == 0 ? slider.max : slider.min))
      case .stepper(let stepper): model.set(stepper.id, to: .integer(.max))
      case .field(let field): model.set(field.id, to: .string("Typed\nhere"))
      case .choice(let choice): model.set(choice.id, to: .array([.string("o1")]))
      case .picker(let picker): model.set(picker.id, to: .string("o1"))
      case .chart(let chart): model.reading[chart.id] = 5
      case .board(let board):
        // One that is there goes to the last lane, and one that is not is passed over.
        let thing = board.lanes.lazy.flatMap(\.tokens).first.map { $0.id ?? $0.title }
        model.arrange(
          board.id, as: Rules.moved(thing ?? "gone", in: board, to: board.lanes.count - 1, at: 9))
      case .tree(let tree):
        model.arrange(tree.id, as: Rules.swapped(tree.nodes.map(\.id), 0, 1) + ["gone"])
      case .drawing(let drawing):
        let seats = drawing.shapes.filter { $0.kind == .seat }.map { $0.id ?? $0.title ?? "" }
        model.arrange(drawing.id, as: Array(seats.reversed()))
      default: break
      }
    }
  }

  private static func decoded(_ view: OddViews.Object) throws -> KitView {
    try JSONDecoder().decode(KitView.self, from: JSONSerialization.data(withJSONObject: view))
  }

  /// For the host's own check of these views: `XINU_HOSTILE_OUT=<file> swift test --filter hostileViewsAreWritten`.
  @Test(
    .enabled(
      if: environment["XINU_HOSTILE_OUT"] != nil,
      "only writes a file; runs by hand: XINU_HOSTILE_OUT=<file> swift test"))
  func hostileViewsAreWritten() throws {
    let file = URL(filePath: try #require(Self.environment["XINU_HOSTILE_OUT"]))
    let all = (0..<Self.count).flatMap { seed in
      let sent = OddViews.view(UInt64(seed))
      return [sent.first, sent.second]
    }
    try JSONSerialization.data(withJSONObject: all).write(to: file)
  }
}

/// Like `size(of:)`, and it draws too, so that what a canvas does runs as well.
@MainActor
private func drawnSize(of view: some View, width: CGFloat, size: DynamicTypeSize) -> CGSize {
  let renderer = ImageRenderer(
    content: view.environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
      .environment(\.locale, Locale(identifier: "en_GB")).environment(\.timeZone, .gmt)
      .dynamicTypeSize(size))
  renderer.proposedSize = ProposedViewSize(width: width, height: nil)
  let context = CGContext(
    data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 32,
    space: CGColorSpaceCreateDeviceRGB(),
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
  var found = CGSize.zero
  renderer.render { size, draw in
    found = size
    if let context { draw(context) }
  }
  return found
}
