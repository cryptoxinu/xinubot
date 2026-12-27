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
  /// The one that a notice named stands first.
  var first: String?
  var task: OfTask?
  @State private var usage = Reading<Usage>()
  @State private var wanted: [String: Int] = [:]
  @Environment(\.leave) private var leave

  /// A task that waits for more money. Its limit is in no list of the Mac's.
  struct OfTask {
    let run: RunId
    let now: Int
  }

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
                standing: usage.value?.limit(limit), note: note(limit), id: limit.key
              ) { wanted[limit.key] = $0 }
            }
            VStack(alignment: .leading, spacing: Space.s) {
              if let away = usage.value?.limit(.awayInMonth) {
                Text(
                  "Of the month at most \(Money.words(away.ceilingMicro)) may go while you are away."
                )
              }
              Text(verbatim: SpendingWords.routines)
            }
            .font(Letters.small).foregroundStyle(Tint.text2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.s)
            .accessibilityElement(children: .combine).accessibilityAddTraits(.words)
            .accessibilityIdentifier("limits.routines")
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
      if task != nil { await roster.access.load() }
      // What is in force now needs no change any more.
      for limit in limits where now(limit) == wanted[limit.key] { wanted[limit.key] = nil }
    }
  }

  private var limits: [SpendingLimit] {
    let more = (usage.value?.limits ?? []).map { SpendingLimit(key: $0.key) }
    let all =
      (task == nil ? [] : [.task]) + SpendingLimit.usual
      + more.filter { !SpendingLimit.usual.contains($0) && $0 != .awayInMonth }
    return all.filter { $0.key == first } + all.filter { $0.key != first }
  }

  /// What counts now.
  private func now(_ limit: SpendingLimit) -> Int? {
    guard limit == .task, let task else { return usage.value?.limit(limit)?.ceilingMicro }
    let raised = roster.access.rules?.items.first {
      $0.kind == "limit" && $0.key == "run:\(task.run)"
    }
    guard case .object(let value)? = raised?.value,
      case .integer(let micro)? = value["ceilingMicro"]
    else { return task.now }
    return max(task.now, Int(micro))
  }

  private func name(_ bot: Slug) -> String { roster.entry(bot)?.face.name ?? Words.space(bot) }

  private func amount(_ limit: SpendingLimit) -> Int {
    if let wanted = wanted[limit.key] { return wanted }
    guard let now = now(limit) else { return limit.suggested }
    // It stands still at this amount, so the next one is offered.
    let isStuck = limit == .task && now == task?.now
    return isStuck ? SpendingLimit.next(now, up: true) ?? now : now
  }

  /// The amount that still has to be signed. A limit that was never set counts with what is offered.
  private func change(_ limit: SpendingLimit) -> Int? {
    let amount = amount(limit)
    return now(limit) == amount ? nil : amount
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
    return SpendingWords.notYet(now(limit))
  }

  private func sign(_ changes: [Change]) {
    let ask = OwnerAsk.limits(changes.map { ($0.limit.key, $0.amount) }, ofRun: task?.run)
    Task { await stage.perform(.sign(ask), card: nil) }
  }
}

/// One amount and two buttons that move it.
private struct LimitCard: View {
  let title: String
  let line: String
  let amount: Int
  /// Where it stands now. Nil for one that was never set.
  let standing: Usage.Limit?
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
      if let standing {
        let words = Text(verbatim: Self.words(standing)).font(Letters.small)
        if SpendingWords.isNear(standing) {
          Label {
            words
          } icon: {
            Image(systemName: "exclamationmark.circle")
          }
          .font(Letters.small).foregroundStyle(Tint.ink)
        } else {
          words.foregroundStyle(Tint.text2)
        }
      }
      if let note {
        Text(verbatim: note).font(Letters.small.medium).foregroundStyle(Tint.ink)
      }
    }
    .padding(Space.l).ground(.card)
    .modifier(
      LimitAccess(
        title: title, line: line, amount: amount, standing: standing.map(Self.words), note: note,
        set: set)
    )
    .accessibilityIdentifier("limit.\(id)")
  }

  private static func words(_ limit: Usage.Limit) -> String {
    "\(SpendingWords.left(limit)). \(SpendingWords.standing(limit))"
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
  let standing: String?
  let note: String?
  let set: (Int) -> Void

  func body(content: Content) -> some View {
    if Compat.isPhone {
      content.accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "\(title). \(line)"))
        .accessibilityValue(
          Text(
            verbatim: [Money.words(amount), standing, note]
              .compactMap(\.self).joined(separator: ". "))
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
