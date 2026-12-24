import Look
import SwiftUI
import XinuProtocol

/// How fresh a view is. The app says which; every look of it is the kit's.
public enum KitFreshness: Sendable, Equatable {
  /// The bot is at work and nothing is there yet. The line is what it does now.
  case waiting(String?)
  case fresh
  /// Not read again since the time that the head shows, and why.
  case old(Why)

  public enum Why: Sendable, Equatable { case cannotReach, notRefreshed }
}

/// The frame of a view before its data is there: bars where words will be, and the bot at work.
struct WaitingView: View {
  let line: String?
  @Environment(\.kitBot) private var bot
  @Environment(\.kitForm) private var form

  var body: some View {
    VStack(alignment: .leading, spacing: KitSpace.card) {
      VStack(alignment: .leading, spacing: Space.s) {
        bar(KitSize.waitingLabel)
        bar(KitSize.waitingLead)
        bar(KitSize.waitingNote)
      }
      RoundedRectangle.kit(KitCorner.note).fill(Tint.fill)
        .frame(height: form == .card ? KitSize.waitingChart : KitSize.chartLead)
      HStack(spacing: Space.s) {
        Avatar(bot, state: .working, size: KitSize.waitingAvatar)
        Text(verbatim: line ?? KitWords.isWorking(bot.name)).letters(.small)
          .foregroundStyle(Tint.text2).wraps()
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: line ?? KitWords.isWorking(bot.name)))
  }

  private func bar(_ size: CGSize) -> some View {
    RoundedRectangle.kit(KitCorner.waiting).fill(Tint.fill)
      .frame(width: size.width, height: size.height)
  }
}

/// How old the view is, why, and one try. The age comes from the same time stamp that the head shows.
struct OldLine: View {
  @Environment(KitModel.self) private var model
  @Environment(\.kitTap) private var tap
  @Environment(\.kitNow) private var fixed
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    if case .old(let why) = model.freshness {
      let layout =
        size.isAccessibilitySize
        ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.s))
        : AnyLayout(HStackLayout(spacing: Space.s))
      layout {
        // Said anew every minute, so that a view that lies open does not grow young.
        TimelineView(.everyMinute) { minute in
          line(why, now: Millis((fixed ?? minute.date).timeIntervalSince1970 * 1000))
        }
        retry
      }
    }
  }

  private func line(_ why: KitFreshness.Why, now: Millis) -> some View {
    let age = model.view.asOf.map { Rules.sayAge(now: now, asOf: $0) + "." }
    let reason = why == .cannotReach ? KitWords.cannotReach : KitWords.notRefreshed
    return HStack(alignment: .top, spacing: Space.s) {
      Image(systemName: "wifi.slash").font(KitSymbol.small).accessibilityHidden(true)
        .frame(minHeight: KitSize.noteLine)
      Text(verbatim: [age, reason].compactMap(\.self).joined(separator: "\n")).letters(.small)
        .wraps()
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .foregroundStyle(Tint.text2)
  }

  private var retry: some View { QuietAction(.tryNow, id: "kit.tryNow") { tap.retry() } }
}

/// What stands over the foot for a while: how old the view is, what the bot changed, what became of a tap.
struct FootLines: View {
  @Environment(KitModel.self) private var model
  @Environment(\.kitTap) private var tap

  var body: some View {
    OldLine()
    if let changed = model.changed {
      HStack(alignment: .firstTextBaseline, spacing: Space.s) {
        line(changed).frame(maxWidth: .infinity, alignment: .leading)
        QuietAction(.undo, id: "kit.undo") { tap.undo() }
      }
    }
    if let said = model.said { line(said) }
  }

  private func line(_ words: String) -> some View {
    Text(verbatim: words).letters(.small).foregroundStyle(Tint.text2).wraps()
  }
}

/// Nothing yet: the bot, one line of how to start, and one act.
struct EmptyKit: View {
  let how: String?
  let action: Action?
  @Environment(\.kitBot) private var bot

  var body: some View {
    VStack(spacing: KitSpace.card) {
      VStack(spacing: KitSpace.empty) {
        Avatar(bot, size: KitSize.emptyAvatar)
        Text(verbatim: KitWords.nothingYet).letters(.title).foregroundStyle(Tint.ink)
          .padding(.top, KitSpace.emptyTitle)
        if let how {
          Text(verbatim: how).letters(.small).foregroundStyle(Tint.text2)
            .multilineTextAlignment(.center).wraps()
        }
      }
      if let action {
        KitPill(action: action).frame(maxWidth: .infinity, alignment: .trailing)
      }
    }
    .frame(maxWidth: .infinity)
  }
}
