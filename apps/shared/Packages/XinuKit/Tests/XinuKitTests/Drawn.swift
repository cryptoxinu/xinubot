import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

import struct Look.BotLook

@testable import XinuKit

/// One of the thirteen drawn views, as a bot would send it, with the bot and the moment it is drawn for.
struct Drawn: Decodable, Sendable, CustomTestStringConvertible {
  let name: String
  let bot: String
  let now: String
  let view: KitView

  var testDescription: String { name }

  static let all: [Drawn] = {
    let folder = URL(filePath: #filePath)
      .appending(path: "../../../../../../../tools/fixtures/views").standardized
    let files =
      (try? FileManager.default.contentsOfDirectory(
        at: folder, includingPropertiesForKeys: nil)) ?? []
    return files.filter { $0.pathExtension == "json" }
      .sorted { $0.lastPathComponent < $1.lastPathComponent }
      .compactMap { try? JSONDecoder().decode(Drawn.self, from: Data(contentsOf: $0)) }
  }()

  static func id(_ number: Int) -> Drawn {
    all.first { $0.view.id.hasSuffix(number < 10 ? "0\(number)" : "\(number)") } ?? all[0]
  }

  private static let looks: [String: (AvatarShape, AvatarColour)] = [
    "egg": (.egg, .tomato), "mara": (.spark, .tangerine), "ledger": (.hex, .leaf),
    "post": (.block, .sky), "atlas": (.drop, .teal), "scout": (.bean, .cocoa),
    "pantry": (.bloom, .honey), "fixit": (.gem, .slate), "coach": (.dome, .pink),
    "juno": (.clover, .berry),
  ]

  var look: BotLook {
    let (shape, colour) = Self.looks[bot] ?? (.egg, .tomato)
    let name = bot == "egg" ? "Poppy" : bot.capitalized
    return BotLook(slug: bot, name: name, shape: shape, colour: colour)
  }

  static let clock = Clock(
    now: .now, locale: Locale(identifier: "en_GB"), calendar: Calendar(identifier: .gregorian),
    timeZone: .gmt)

  var date: Date { Self.clock.stamp(now).date ?? .now }
}

enum Spot: String, CaseIterable, Sendable {
  case card, page, panel
  /// What is left of the width for a view on the smallest phone, the usual one and the largest; on the Mac the panel at
  /// its smallest, a window with one column and one with two.
  var widths: [CGFloat] {
    let isPhone = Size.target == Size.touch
    return switch self {
    case .card: isPhone ? [280, 334, 400] : [334, 460]
    case .page: isPhone ? [280, 353, 400] : [440, 620, 920]
    case .panel: isPhone ? [] : [484, 564]
    }
  }
}

@MainActor
extension Drawn {
  func model() -> KitModel { KitModel(view) }

  @ViewBuilder func drawn(
    _ spot: Spot, _ model: KitModel? = nil,
    act: @escaping @MainActor @Sendable (KitOutgoing) -> Void = { _ in }
  ) -> some View {
    let model = model ?? self.model()
    Group {
      switch spot {
      case .card: KitCard(model, bot: look, act: act)
      case .page: KitPage(model, bot: look, act: act)
      case .panel: KitPanel(model, bot: look, act: act)
      }
    }
    .drawnStill(at: date)
  }
}

extension View {
  func drawnStill(at date: Date) -> some View {
    environment(\.kitIsPicture, true).environment(\.kitNow, date)
      .environment(\.calendar, Calendar(identifier: .gregorian))
  }
}

/// How large a view becomes where it is offered a width, without making a picture of it.
@MainActor
func size(
  of view: some View, width: CGFloat, size: DynamicTypeSize = .large, dark: Bool = false
) -> CGSize {
  let renderer = ImageRenderer(
    content: view.environment(\.avatarsHoldStill, true).environment(\.glassIsSolid, true)
      .environment(\.colorScheme, dark ? .dark : .light)
      .environment(\.locale, Locale(identifier: "en_GB")).environment(\.timeZone, .gmt)
      .dynamicTypeSize(size))
  renderer.proposedSize = ProposedViewSize(width: width, height: nil)
  var found = CGSize.zero
  renderer.render { size, _ in found = size }
  return found
}
