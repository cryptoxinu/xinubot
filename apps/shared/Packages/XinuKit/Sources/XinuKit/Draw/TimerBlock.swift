import Look
import SwiftUI
import XinuProtocol

/// The time that is left, with a ring around the one thing to tap. Nothing starts or rings by itself.
struct TimerView: View {
  let block: TimerBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitTimers) private var shared
  @State private var own = KitTimers()

  var body: some View {
    let timers = shared ?? own
    let key = KitTimers.Key(view: model.view.id, block: block.id)
    WithClock { clock in
      if let end = end(timers.stands[key], clock) {
        Ticking(countdown: end, clock: clock) { face(timers, key, $0) }
      } else {
        face(timers, key, clock)
      }
    }
  }

  private func end(_ stand: KitTimers.Stand?, _ clock: Clock) -> Countdown? {
    if let until = block.until { return Countdown(until, clock) }
    if case .runs(let until, _)? = stand { return Countdown(until: until) }
    return nil
  }

  private func face(_ timers: KitTimers, _ key: KitTimers.Key, _ clock: Clock) -> some View {
    TimerFace(
      words: TimerWords(block, timers.stands[key], asOf: model.view.asOf, clock),
      label: block.label,
      isSilent: timers.silent.contains(key), tap: { tap(timers, key, clock) },
      reset: block.until == nil && timers.stands[key] != nil ? { timers.stop(key) } : nil)
  }

  /// `drawn` is the moment that was drawn last; a tap comes a little later.
  private func tap(_ timers: KitTimers, _ key: KitTimers.Key, _ drawn: Clock) {
    let now = max(Date.now, drawn.now)
    let (title, body) = (model.view.title, block.label)
    if block.until != nil {
      if case .runs? = timers.stands[key] { return timers.stop(key) }
      guard let end = Countdown(block.until, drawn.at(now)), end.until > now else { return }
      return timers.run(
        key, until: end.until, of: end.until.timeIntervalSince(now), title: title, body: body)
    }
    let whole = Double(block.seconds ?? 0)
    switch timers.stands[key] {
    case .runs(let until, _)? where until > now: timers.pause(key, now: now)
    case .rests(let left, _)?:
      timers.start(key, seconds: left, of: whole, title: title, body: body, now: now)
    default: timers.start(key, seconds: whole, of: whole, title: title, body: body, now: now)
    }
  }
}

/// What a timer says at one moment.
struct TimerWords: Equatable {
  enum Act: Equatable { case start, pause, goOn, ring, doNotRing }

  let time: String
  let spoken: String
  /// How much of it is over, from 0 to 1.
  let share: Double
  /// Nil: there is nothing left to do with it.
  let act: Act?

  init(_ block: TimerBlock, _ stand: KitTimers.Stand?, asOf: Millis?, _ clock: Clock) {
    if let until = block.until {
      guard let end = Countdown(until, clock) else {
        (time, spoken, share, act) = (until, until, 0, nil)
        return
      }
      let left = end.until.timeIntervalSince(clock.now)
      let from = asOf.map { Date(timeIntervalSince1970: Double($0) / 1000) } ?? clock.now
      let whole = end.until.timeIntervalSince(from)
      time = end.left(clock) ?? KitWords.over
      spoken = end.spoken(clock)
      share = left <= 0 ? 1 : whole > 0 ? min(max(1 - left / whole, 0), 1) : 0
      let isSet = if case .runs? = stand { true } else { false }
      // A day has no moment at which it could ring.
      act = left <= 0 || end.isDay ? nil : isSet ? .doNotRing : .ring
      return
    }
    let whole = Double(max(block.seconds ?? 0, 0))
    func said(_ left: Double) -> (String, String) {
      let end = Countdown(until: clock.now.addingTimeInterval(left))
      return (end.left(clock) ?? KitWords.over, end.spoken(clock))
    }
    func over(_ left: Double, _ whole: Double) -> Double {
      whole > 0 ? min(max(1 - left / whole, 0), 1) : 0
    }
    switch stand {
    case .runs(let until, let of)?:
      let left = until.timeIntervalSince(clock.now)
      (time, spoken) = said(left)
      share = over(left, of)
      act = left > 0 ? .pause : .start
    case .rests(let left, let of)?:
      (time, spoken) = said(left)
      share = over(left, of)
      act = .goOn
    case nil:
      (time, spoken) = said(whole)
      share = 0
      act = whole > 0 ? .start : nil
    }
  }
}

extension TimerWords.Act {
  var words: String {
    switch self {
    case .start: KitWords.start
    case .pause: KitWords.pause
    case .goOn: KitWords.goOn
    case .ring: KitWords.ring
    case .doNotRing: KitWords.doNotRing
    }
  }
  var symbol: String {
    switch self {
    case .start, .goOn: "play.fill"
    case .pause: "pause.fill"
    case .ring: "bell"
    case .doNotRing: "bell.fill"
    }
  }
}

private struct TimerFace: View {
  let words: TimerWords
  let label: String
  let isSilent: Bool
  let tap: () -> Void
  let reset: (() -> Void)?

  var body: some View {
    VStack(alignment: .leading, spacing: KitSpace.heading) {
      Sides(gap: KitSpace.row) {
        HStack(spacing: KitSpace.timer) {
          Button {
            tap()
          } label: {
            ring
          }
          .buttonStyle(RowStyle()).disabled(words.act == nil)
          .accessibilityIdentifier("kit.timer")
          .accessibilityLabel(Text(verbatim: words.act?.words ?? KitWords.timer))
          .target()
          VStack(alignment: .leading, spacing: 0) {
            Text(verbatim: words.time).letters(.lead).foregroundStyle(Tint.ink)
              .lineLimit(1).minimumScaleFactor(KitSize.tileShrink)
              .accessibilityLabel(Text(verbatim: words.spoken))
            Text(verbatim: label).letters(.small).foregroundStyle(Tint.text2).wraps()
          }
          .accessibilityElement(children: .combine)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      } note: {
        if let reset { QuietAction(.reset, id: "kit.timer.reset", action: reset) }
      }
      if isSilent {
        Text(verbatim: KitWords.mayNotRing).letters(.small).foregroundStyle(Tint.text2).wraps()
      }
    }
  }

  private var ring: some View {
    ZStack {
      Circle().stroke(Tint.fill, lineWidth: KitSize.timerLine)
      Circle().trim(from: 0, to: words.share)
        .stroke(KitTone.full, style: StrokeStyle(lineWidth: KitSize.timerLine, lineCap: .round))
        .rotationEffect(.degrees(-90))
      if let act = words.act {
        Image(systemName: act.symbol).font(KitSymbol.timer).foregroundStyle(Tint.ink)
      }
    }
    .frame(width: KitSize.timerRing, height: KitSize.timerRing)
    .padding(KitSize.timerLine / 2)
  }
}
