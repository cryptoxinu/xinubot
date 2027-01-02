import Look
import SwiftUI
import XinuCards
import XinuCompat

/// What a task found, compared. Lane L89 fills it from the stored result.
public struct Comparison: Sendable, Equatable {
  public struct Group: Sendable, Equatable {
    public let title: String
    public let offers: [Offer]

    public init(_ title: String, _ offers: [Offer]) {
      self.title = title
      self.offers = offers
    }
  }

  public let task: String
  /// What was asked, and when it was looked up.
  public let line: String
  public let pick: String
  public let reason: String
  public let groups: [Group]

  public init(task: String, line: String, pick: String, reason: String, groups: [Group]) {
    self.task = task
    self.line = line
    self.pick = pick
    self.reason = reason
    self.groups = groups
  }

  /// For a table of another app: one row on each line, the cells apart by tabs.
  var asText: String {
    let rows = groups.flatMap { group in
      [[group.title, "Source", "Price", "Fees", "Total", "Seen"]]
        + group.offers.map {
          [$0.name, $0.source, $0.price, $0.fees, $0.notChecked ?? $0.total, $0.seen]
        }
    }
    return ([pick, reason, ""] + rows.map { $0.joined(separator: "\t") }).joined(separator: "\n")
  }
}

/// The whole comparison beside the talk, with every row.
public struct ComparisonPanel: View {
  private let bot: BotFace
  private let comparison: Comparison
  private let searchAgain: () -> Void
  @Environment(Desk.self) private var desk

  public init(_ bot: BotFace, _ comparison: Comparison, searchAgain: @escaping () -> Void) {
    self.bot = bot
    self.comparison = comparison
    self.searchAgain = searchAgain
  }

  private var expand: (() -> Void)? {
    guard desk.isFull || !desk.panelCoversTalk else { return nil }
    return { desk.fill(!desk.isFull) }
  }

  public var body: some View {
    SidePanel(
      bot, state: .idle, title: Text(verbatim: comparison.task),
      line: Text(verbatim: comparison.line), isFull: desk.isFull,
      expand: expand, close: desk.closePanel
    ) {
      VStack(alignment: .leading, spacing: 0) {
        Text(verbatim: comparison.pick).font(Letters.pick).tracking(Tracking.title)
          .foregroundStyle(Tint.ink)
          .padding(.top, Corner.menu).textSelection(.enabled)
        Text(verbatim: comparison.reason).font(Letters.row.weight(.regular))
          .foregroundStyle(Tint.text2).lines(.page).padding(.top, Space.xs).textSelection(.enabled)
        ForEach(Array(comparison.groups.enumerated()), id: \.offset) { index, group in
          OfferTable(group.title, group.offers).padding(.top, index == 0 ? Corner.menu : Space.page)
        }
      }
      .padding(.horizontal, Space.xs).padding(.bottom, Space.m)
    } foot: {
      Pill("Search again", .pale, id: "comparison.again", action: searchAgain)
        .padding(.leading, Space.xs)
      Spacer(minLength: 0)
      QuietAction(.copy, id: "comparison.copy") { Compat.copy(comparison.asText) }
        .padding(.trailing, Space.xs)
    }
  }
}
