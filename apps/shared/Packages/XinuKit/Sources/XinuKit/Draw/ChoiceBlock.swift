import Look
import SwiftUI
import XinuProtocol

/// One or several of a few: chips, a segment, lettered answers, or a quiz that knows its answer.
struct ChoiceView: View {
  let block: ChoiceBlock
  @Environment(KitModel.self) private var model

  var body: some View {
    let wishesHold = model.stillAsChecked(block)
    let options = (block.options ?? []).map { KitOption($0, isChecked: wishesHold) }
    let picked = model.picked(block)
    switch block.kind {
    case .segment:
      SegmentControl(options: options, picked: picked.first, label: block.label) {
        model.pick($0, in: block)
      }
    case .quiz: QuizView(block: block)
    case .answers:
      VStack(alignment: .leading, spacing: KitSpace.heading) {
        if let label = block.label { QuestionLine(words: label) }
        AnswerStack {
          ForEach(Array(options.enumerated()), id: \.element.id) { place, option in
            let isOn = picked.contains(option.id)
            ChoiceRow(
              key: ChoiceRow.key(place), text: Text(verbatim: option.title),
              state: isOn ? .picked : .open, id: "kit.\(block.id).\(place)"
            ) { model.pick(option.id, in: block) }
          }
        }
      }
    case .chips, .unknown:
      KitGroup(title: block.label, aside: kept(options)) {
        Chips(options: options, picked: Set(picked)) { model.pick($0, in: block) }
      }
    }
  }

  /// Wishes are counted by the kit: "4 of 5 kept". The bot checked them for what it sent, so once something was moved
  /// none of them is said to hold.
  private func kept(_ options: [KitOption]) -> String? {
    let wishes = options.filter(\.isWish)
    guard !wishes.isEmpty else { return nil }
    guard wishes.contains(where: { $0.state != nil }) else { return KitWords.unchecked }
    return KitWords.kept(wishes.count { $0.state == .kept }, of: wishes.count)
  }
}

struct KitOption: Identifiable {
  let id: RowId
  let title: String
  /// Nothing for what can be picked, and for a wish that nobody has checked since something was moved.
  let state: ChoiceOption.State?
  let isWish: Bool

  init(_ option: ChoiceOption, isChecked: Bool = true) {
    id = option.id ?? option.title
    title = option.title
    isWish = option.state != nil
    state = isChecked ? option.state : nil
  }

  /// A wish as it is read out.
  var said: String {
    switch state {
    case nil: KitWords.unchecked
    case .broken: KitWords.broken
    default: KitWords.holds
    }
  }
}

extension KitModel {
  /// Whether what the bot said of the wishes here is about what stands there now.
  func stillAsChecked(_ block: ChoiceBlock) -> Bool {
    let hasWishes = (block.options ?? []).contains { $0.state != nil }
    return !hasWishes || !isRearranged
  }

  func picked(_ block: ChoiceBlock) -> [RowId] {
    guard case .array(let values)? = state[block.id] else { return block.value ?? [] }
    return values.compactMap(\.said)
  }

  func pick(_ option: RowId, in block: ChoiceBlock) {
    // From what was moved, so that a tap on one control leaves every other as the bot sends it.
    move(to: Rules.chosen(block, state: state, option: option))
  }
}

/// Short words on capsules that flow over as many lines as they need.
private struct Chips: View {
  let options: [KitOption]
  let picked: Set<RowId>
  let pick: (RowId) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Sentence(gap: Space.s, line: KitSize.chip, between: Space.s) {
      ForEach(options) { option in
        let isOn = picked.contains(option.id)
        if !option.isWish {
          Button {
            pick(option.id)
          } label: {
            Chip(option: option, isOn: isOn)
          }
          .buttonStyle(RowStyle())
          .accessibilityAddTraits(isOn ? .isSelected : [])
          .target()
        } else {
          Chip(option: option, isOn: false)
            .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
            .accessibilityLabel(Text(verbatim: option.title))
            .accessibilityValue(Text(verbatim: option.said))
        }
      }
    }
    .animation(Motion.unless(reduceMotion), value: picked)
  }
}

private struct Chip: View {
  let option: KitOption
  let isOn: Bool
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    let isBroken = option.state == .broken
    let isMarked = isOn || option.state != nil
    HStack(spacing: KitSpace.sign) {
      if isMarked {
        Image(systemName: isBroken ? "xmark" : "checkmark").font(KitSymbol.chip)
          .foregroundStyle(isBroken ? Tint.danger : Tint.ink).accessibilityHidden(true)
      }
      Text(verbatim: option.title).letters(.chip)
        .foregroundStyle(isMarked ? Tint.ink : Tint.text2)
        .lineLimit(size.isAccessibilitySize ? nil : 1).multilineTextAlignment(.leading)
    }
    .padding(.leading, isMarked ? KitSpace.chipMarked : KitSpace.chip)
    .padding(.trailing, KitSpace.chip)
    .frame(minHeight: KitSize.chip)
    .background(ground(isBroken: isBroken), in: .kit(KitSize.chip / 2))
    .overlay {
      if !isMarked {
        RoundedRectangle.kit(KitSize.chip / 2)
          .strokeBorder(Tint.hairline, lineWidth: KitSize.outline)
      }
    }
  }

  private func ground(isBroken: Bool) -> Color {
    if isBroken { return Tint.dangerSoft }
    return isOn ? Tint.fill : option.state == .kept ? Tint.fillSoft : .clear
  }
}

/// One of up to five short words on a common capsule. It is one row at every text size; where the words are too long
/// for it, it scrolls sideways.
struct SegmentControl: View {
  let options: [KitOption]
  let picked: RowId?
  let label: String?
  let pick: (RowId) -> Void
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    ViewThatFits(in: .horizontal) {
      row.frame(maxWidth: Size.target == Size.pointer ? KitSize.segmentWidest : .infinity)
      StripScroll { row }
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel(Text(verbatim: label ?? ""))
    .animation(Motion.unless(reduceMotion), value: picked)
  }

  private var row: some View {
    Evenly { each }
      .padding(KitSpace.segment)
      .background(Tint.fill, in: .capsule)
  }

  private var each: some View {
    ForEach(options) { option in
      let isOn = option.id == picked
      Button {
        pick(option.id)
      } label: {
        Text(verbatim: option.title).letters(.chip).lineLimit(1).fixedSize()
          .foregroundStyle(isOn ? Tint.ink : Tint.text2)
          .padding(.horizontal, size.isAccessibilitySize ? Space.m : Space.tight)
          .padding(.vertical, size.isAccessibilitySize ? Space.xs : 0)
          .frame(maxWidth: .infinity, minHeight: KitSize.segment - KitSpace.segment * 2)
          .background { if isOn { SegmentThumb() } }
          .contentShape(.rect)
      }
      .buttonStyle(RowStyle())
      .accessibilityAddTraits(isOn ? .isSelected : [])
      .target()
    }
  }
}

/// What is asked: the headline over its answers.
private struct QuestionLine: View {
  let words: String

  var body: some View {
    Text(verbatim: words).letters(.question).foregroundStyle(Tint.ink).wraps()
      .frame(maxWidth: .infinity, alignment: .leading).accessibilityAddTraits(.isHeader)
  }
}

/// Answers below each other. In the largest letters one fills its row, so there is air between two.
private struct AnswerStack<Answers: View>: View {
  @ViewBuilder let answers: Answers
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    VStack(spacing: size.isAccessibilitySize ? Space.s : 0) { answers }
  }
}

// MARK: Quiz

/// Questions one at a time. One that was missed comes back at the end.
struct QuizView: View {
  let block: ChoiceBlock
  @Environment(KitModel.self) private var model
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    let quiz = Rules.quiz(block, state: model.state)
    VStack(alignment: .leading, spacing: KitSpace.card) {
      if let question = quiz.question.map({ (block.questions ?? [])[$0] }) {
        VStack(alignment: .leading, spacing: KitSpace.heading) {
          QuestionLine(words: question.title)
          AnswerStack {
            ForEach(Array(question.options.enumerated()), id: \.offset) { place, _ in
              answer(place, question, quiz)
            }
          }
        }
        if quiz.chosen != nil, let why = question.why {
          Text(verbatim: why).letters(.small).foregroundStyle(Tint.text2).wraps()
        }
      }
      Meter(share: quiz.question == nil ? 1 : Double(quiz.place) / Double(max(quiz.of, 1)))
      HStack(spacing: Space.l) {
        Text(verbatim: KitWords.quiz(right: quiz.right, again: quiz.toRepeat)).letters(.small)
          .foregroundStyle(Tint.text2).frame(maxWidth: .infinity, alignment: .leading)
        if quiz.chosen != nil || quiz.question == nil { next(isOver: quiz.question == nil) }
      }
      .frame(minHeight: Size.pill)
    }
    .animation(Motion.unless(reduceMotion), value: quiz)
  }

  /// The one that is right turns bold with a check, also when another was tapped, and the others step back.
  private func answer(_ place: Int, _ question: Question, _ quiz: Quiz) -> some View {
    let option = question.options[place]
    let isOpen = quiz.chosen == nil
    let isRight = option == question.right
    return HStack(spacing: Space.s) {
      ChoiceRow(
        key: ChoiceRow.key(place), text: Text(verbatim: option),
        state: isOpen ? .open : isRight ? .picked : .passedOver, id: "kit.quiz.\(place)"
      ) {
        model.move(to: Rules.answered(block, state: model.state, option: place))
      }
      if !isOpen, isRight || place == quiz.chosen {
        Image(systemName: isRight ? "checkmark" : "xmark").font(KitSymbol.answer)
          .foregroundStyle(isRight ? Tint.good : Tint.danger)
          .accessibilityLabel(Text(verbatim: isRight ? KitWords.right : KitWords.wrong))
      }
    }
  }

  private func next(isOver: Bool) -> some View {
    Pill(
      .pale, id: "kit.quiz.next",
      action: { model.apply(LocalOp(op: isOver ? .reset : .next, block: block.id)) },
      words: { Text(verbatim: isOver ? KitWords.again : KitWords.next).wraps() })
  }
}
