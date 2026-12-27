import Look
import SwiftUI
import XinuProtocol

/// One number that matters, large where it leads.
struct StatView: View {
  let block: StatBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitLeads) private var leads
  @Environment(\.kitForm) private var form
  @Environment(\.kitBeside) private var isBeside
  @ScaledMetric(relativeTo: .body) private var letter: CGFloat = 1

  var body: some View {
    WithClock { clock in
      VStack(alignment: .leading, spacing: Space.s) {
        if let countdown = Countdown(block.until, clock) {
          Ticking(countdown: countdown, clock: clock) { now in
            stat(StatWords(block, now, in: model.view)).accessibilityAddTraits(.updatesFrequently)
          }
        } else {
          let said = StatWords(block, clock, in: model.view)
          if said.isProgress { progress(said) } else { stat(said) }
        }
        if let action = model.action(block.action) {
          if action.role == .quiet {
            KitWord(action: action)
          } else {
            KitPill(action: action, size: .small)
          }
        }
      }
    }
  }

  /// How far a piece of work is: what it is, and its bar. The head of the card counts it in words.
  private func progress(_ said: StatWords) -> some View {
    VStack(alignment: .leading, spacing: KitSpace.stats) {
      if block.label != nil || form != .card {
        Sides {
          Text(verbatim: block.label ?? "").letters(.text).foregroundStyle(Tint.text2).wraps()
            .frame(maxWidth: .infinity, alignment: .leading)
        } note: {
          if form != .card {
            Text(verbatim: said.sum).letters(.smallNumbers).foregroundStyle(Tint.text2).wraps()
          }
        }
      }
      if let share = said.share { Meter(share: share) }
    }
    .padding(.top, form == .card && block.label != nil ? KitSpace.workLift : 0)
    .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
    .accessibilityLabel(Text(verbatim: said.spoken))
  }

  private func stat(_ said: StatWords) -> some View {
    Group {
      VStack(alignment: .leading, spacing: 0) {
        if let label = block.label {
          Text(verbatim: label).letters(.small).foregroundStyle(Tint.text2).cut()
        }
        number(said).padding(.top, leads ? said.lift : 0)
        if said.change != nil || said.note != nil {
          below(said).padding(.top, leads ? said.noteGap : 0)
        }
        if let share = said.share {
          Meter(share: share).padding(.top, leads ? KitSpace.stats : Space.tight)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
      .accessibilityLabel(Text(verbatim: said.spoken))
    }
  }

  private func number(_ said: StatWords) -> some View {
    let value = Text(verbatim: said.value)
      .font((leads ? said.isCount ? KitLetters.count : .lead : .value).face)
    let unit = said.unit.map {
      Text(verbatim: "\u{2004}\($0)").font((leads ? KitLetters.leadUnit : .small).face)
        .tracking(0).foregroundStyle(Tint.text2)
    }
    return Text("\(value)\(unit ?? Text(verbatim: ""))")
      .letters(leads ? said.isCount ? .count : .lead : .value).foregroundStyle(Tint.ink)
      // A figure is never broken in two.
      .fixedSize(horizontal: isBeside && said.isFigure, vertical: true)
  }

  private func below(_ said: StatWords) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: KitSpace.sign) {
      if let change = said.change {
        Triangle(isDown: change.isDown)
          .fill(change.isDown ? Tint.danger : Tint.good)
          .frame(width: KitSize.triangle.width * letter, height: KitSize.triangle.height * letter)
      }
      Text(verbatim: [said.change?.words, said.note].compactMap(\.self).joined(separator: " "))
        .letters(leads ? said.isCount ? .countNote : .leadNote : .smallNumbers).foregroundStyle(
          Tint.text2
        ).wraps()
    }
  }
}

/// What a stat says, worked out once for the eye and for VoiceOver.
struct StatWords {
  let label: String?
  let value: String
  let unit: String?
  let change: (words: String, isDown: Bool)?
  let note: String?
  /// How much of the goal is reached.
  let share: Double?
  /// Steps done of all steps.
  let isProgress: Bool
  /// A whole number with no label: the number is the view.
  let isCount: Bool
  /// A number with a short unit.
  let isFigure: Bool
  /// What is left of the time, in whole words.
  let countdown: String?
  /// The time that is left is the value.
  let isCounting: Bool
  /// The note without the time.
  private let bare: String?
  let noteGap: CGFloat
  let lift: CGFloat

  init(_ block: StatBlock, _ clock: Clock, in view: KitView? = nil) {
    label = block.label
    let days: (number: String, unit: String?)? =
      if case .worked(let worked) = block.value { worked.days(clock) } else { nil }
    let own = days.map(\.unit) ?? block.value.ownUnit ?? block.unit
    let ends = Countdown(block.until, clock)
    countdown = ends?.spoken(clock)
    let left = ends.map { $0.left(clock) ?? KitWords.over }
    // A length of time that the bot gave was right when it was sent. What is left of it now takes its place; anything
    // else, a price that ends soon, stands with the countdown under it.
    let isTime = left != nil && Self.isTime(block, own, clock)
    let number = isTime ? nil : block.value.number
    let isSpan = number.map { Said.isSpan($0, own) } ?? false
    // "26%" is one word: such a unit is as large as its number.
    let isWhole = isSpan || number != nil && own.map(Said.standsClose) == true
    value =
      isTime
      ? left ?? ""
      : days?.number
        ?? (isWhole ? block.value.bare(unit: own, clock) : block.value.words(unit: own, clock))
        ?? "\u{2013}"
    let below = block.note.flatMap { Self.sentence($0) ?? $0.amount(clock, in: view) }
    // What the number, its goal or its change lack, once where they lack the same.
    var gaps: [String] = []
    for value in [block.value, block.goal, block.change] {
      if let gap = value?.notKnown(in: view), !gaps.contains(gap) { gaps.append(gap) }
    }
    let soon = isTime ? nil : ends?.note(clock)
    let known = (gaps + [below].compactMap(\.self)).nonEmpty?.joined(separator: " · ")
    (bare, isCounting) = (known, isTime)
    note = [soon, known].compactMap(\.self).nonEmpty?.joined(separator: " · ")
    isProgress =
      if case .worked(let worked) = block.value { worked.rule == .progress } else { false }
    let goal = block.goal?.bare(unit: block.unit, clock)
    unit = goal.map { KitWords.of($0) } ?? (isWhole || isTime ? nil : own)
    share = zip(number, block.goal?.number).flatMap { $1 > 0 ? min(max($0 / $1, 0), 1) : nil }
    change = block.change.flatMap { change in
      change.bare(clock).map { words in
        let isDown = change.goesDown
        let bare = words.drop { "+-\u{2212}".contains($0) }
        return (String(bare), isDown)
      }
    }
    isCount =
      block.label == nil && goal == nil
      && number.map { $0 == $0.rounded() && abs($0) < 1000 } == true
    isFigure = number != nil && (value.count + (unit?.count ?? 0)) <= Self.figure
    lift = isCount ? KitSpace.countLift : block.label == nil ? 0 : KitSpace.leadLift
    noteGap = isCount ? KitSpace.countNote : number == nil ? KitSpace.nameNote : KitSpace.leadNote
  }

  private static let figure = 14
  private static let times: Set<String> = [
    "s", "sec", "min", "mins", "h", "d", "second", "seconds", "minute", "minutes", "hour", "hours",
    "day", "days", "week", "weeks",
  ]

  /// Whether the value itself is a time: "45 min", "2027-03-14", "in 3 days".
  private static func isTime(_ block: StatBlock, _ unit: String?, _ clock: Clock) -> Bool {
    if block.value.number != nil { return unit.map { times.contains($0.lowercased()) } ?? false }
    guard case .text(let text) = block.value else { return false }
    if text == block.until { return true }
    let stamp = clock.stamp(text)
    return stamp.date != nil || stamp.minute != nil
  }

  /// "Three came after a night under 6 hours.": a small count that begins a sentence is a word.
  private static func sentence(_ note: Value) -> String? {
    guard case .worked(let worked) = note, worked.rule == .count, worked.missing ?? 0 == 0,
      let number = note.number,
      let rest = worked.unit, rest.split(separator: " ").count > 2, (0...10).contains(number)
    else { return nil }
    let count = NumberFormatter()
    count.numberStyle = .spellOut
    // The words of the bot are English until a view says otherwise.
    count.locale = Locale(identifier: "en")
    guard let word = count.string(from: number as NSNumber) else { return nil }
    return "\(word.prefix(1).uppercased())\(word.dropFirst()) \(rest)."
  }

  /// "2 of 5 done"
  var sum: String { [value, unit].compactMap(\.self).joined(separator: " ") }

  var spoken: String {
    let way = change.map { KitWords.change($0.words, isDown: $0.isDown) }
    guard let countdown else {
      return [label, sum, way, note].compactMap(\.self).joined(separator: ". ")
    }
    let known = isCounting ? [label, countdown, way, note] : [label, sum, way, countdown, bare]
    return known.compactMap(\.self).joined(separator: ". ")
  }
}

func zip<A, B>(_ first: A?, _ second: B?) -> (A, B)? {
  guard let first, let second else { return nil }
  return (first, second)
}

struct Triangle: Shape {
  let isDown: Bool

  func path(in rect: CGRect) -> Path {
    Path { path in
      path.move(to: CGPoint(x: rect.midX, y: isDown ? rect.maxY : rect.minY))
      path.addLine(to: CGPoint(x: rect.maxX, y: isDown ? rect.minY : rect.maxY))
      path.addLine(to: CGPoint(x: rect.minX, y: isDown ? rect.minY : rect.maxY))
      path.closeSubpath()
    }
  }
}

/// A bar that fills up to its goal, in the colour of what is done.
struct Meter: View {
  let share: Double
  @Environment(\.kitBot) private var bot

  var body: some View {
    Capsule().fill(Tint.fill).frame(height: KitSize.meter)
      .overlay {
        GeometryReader { place in
          Capsule().fill(BotTint(bot.colour).done)
            .frame(width: place.size.width * min(max(share, 0), 1))
        }
      }
      .clipShape(.capsule)
  }
}
