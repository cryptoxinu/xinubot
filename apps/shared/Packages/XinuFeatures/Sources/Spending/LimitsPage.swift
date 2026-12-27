import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// How much may be spent. Each amount is a card of its own, and all that were changed are signed together.
struct LimitsPage: View {
  let workspace: Workspace
  let roster: RosterModel
  let stage: Stage
  @State private var usage = Reading<Usage>()
  @State private var wanted: [String: Int] = [:]
  @Environment(\.leave) private var leave

  var body: some View {
    SidePage("Limits", id: "limits") {
      VStack(spacing: Space.l) {
        HeroWords(
          title: Text("What may it cost?"),
          line: Text("Your bots stop at these amounts and ask you.")
        )
        .padding(.horizontal, Space.xl)
        VStack(spacing: Space.ten) {
          if usage.value != nil {
            ForEach(limits) { limit in
              LimitCard(
                title: limit.title(name), line: limit.line, amount: amount(limit),
                note: note(limit), id: limit.key
              ) { wanted[limit.key] = $0 }
            }
          } else if let problem = usage.problem {
            Text(problem).font(Letters.second).foregroundStyle(Tint.text2)
          } else {
            ComingRows("The amounts are on their way")
          }
        }
        .padding(.horizontal, Space.l)
      }
      .padding(.top, Space.l)
    } buttons: {
      if !changes.isEmpty {
        Pill(size: .large, id: "limits.sign") {
          sign(changes)
        } words: {
          Text(verbatim: changes.count == 1 ? changes[0].allow : "Allow these amounts")
        }
      } else if usage.value != nil {
        Pill("Done", size: .large, id: "limits.done") { leave() }
      }
    }
    .rereads(workspace, stage, on: workspace.news.spending) {
      await usage.read("/usage", of: workspace)
      // What is in force now needs no change any more.
      for limit in limits where usage.value?.limit(limit)?.ceilingMicro == wanted[limit.key] {
        wanted[limit.key] = nil
      }
    }
  }

  private var limits: [SpendingLimit] {
    let more = (usage.value?.limits ?? []).map { SpendingLimit(key: $0.key) }
    return SpendingLimit.usual + more.filter { !SpendingLimit.usual.contains($0) }
  }

  private func name(_ bot: Slug) -> String { roster.entry(bot)?.face.name ?? Words.space(bot) }

  private func amount(_ limit: SpendingLimit) -> Int {
    wanted[limit.key] ?? usage.value?.limit(limit)?.ceilingMicro ?? limit.suggested
  }

  /// The amount that still has to be signed. A limit that was never set counts with what is offered.
  private func change(_ limit: SpendingLimit) -> Int? {
    let amount = amount(limit)
    return usage.value?.limit(limit)?.ceilingMicro == amount ? nil : amount
  }

  private struct Change {
    let limit: SpendingLimit
    let amount: Int
    var allow: String { limit.allow(amount) }
  }

  private var changes: [Change] {
    guard usage.value != nil else { return [] }
    return limits.compactMap { limit in change(limit).map { Change(limit: limit, amount: $0) } }
  }

  /// An amount that was only offered, or moved on this page, looks like one that counts. So it says what counts now.
  private func note(_ limit: SpendingLimit) -> String? {
    guard change(limit) != nil else { return nil }
    return SpendingWords.notYet(usage.value?.limit(limit)?.ceilingMicro)
  }

  private func sign(_ changes: [Change]) {
    let ask = OwnerAsk.limits(changes.map { ($0.limit.key, $0.amount) })
    Task { await stage.perform(.sign(ask), card: nil) }
  }
}

/// One amount and two buttons that move it.
private struct LimitCard: View {
  let title: String
  let line: String
  let amount: Int
  let note: String?
  let id: String
  let set: (Int) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      CardHead(Text(verbatim: title), line: Text(verbatim: line))
      HStack(spacing: Space.s) {
        Text(verbatim: Money.words(amount)).titleLetters().monospacedDigit()
          .foregroundStyle(Tint.ink).contentTransition(.numericText()).lineLimit(1)
          .minimumScaleFactor(Fade.shrink)
          .frame(maxWidth: .infinity, alignment: .leading)
        step("Less", "minus", up: false)
        step("More", "plus", up: true)
      }
      if let note {
        Text(verbatim: note).font(Letters.small.medium).foregroundStyle(Tint.ink)
      }
    }
    .padding(Space.l).ground(.card)
    .modifier(LimitAccess(title: title, line: line, amount: amount, note: note, set: set))
    .accessibilityIdentifier("limit.\(id)")
  }

  private func step(_ name: LocalizedStringKey, _ symbol: String, up: Bool) -> some View {
    let next = SpendingLimit.next(amount, up: up)
    return RoundButton(name, symbol, place: .flat, id: "limit.\(id).\(symbol)") {
      if let next { withAnimation(Motion.calm(Motion.quick)) { set(next) } }
    }
    .background(Tint.fill, in: .circle)
    .disabled(next == nil)
    .accessibilityValue(Text(verbatim: Money.words(amount)))
  }
}

/// On the phone one thing that a swipe up or down moves. The Mac has no role for that, so there the card has its name,
/// and its two buttons are pressed.
private struct LimitAccess: ViewModifier {
  let title: String
  let line: String
  let amount: Int
  let note: String?
  let set: (Int) -> Void

  func body(content: Content) -> some View {
    if Compat.isPhone {
      content.accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(title). \(line)"))
        .accessibilityValue(
          Text(verbatim: [Money.words(amount), note].compactMap(\.self).joined(separator: ". "))
        )
        .accessibilityAdjustableAction { direction in
          if let next = SpendingLimit.next(amount, up: direction == .increment) { set(next) }
        }
    } else {
      content.accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: title))
    }
  }
}
