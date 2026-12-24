import Look
import SwiftUI
import XinuProtocol

/// One or several of a few: chips, a segment, lettered answers, or a quiz that knows its answer.
struct ChoiceView: View {
  let block: ChoiceBlock
  @Environment(KitModel.self) private var model

  var body: some View {
    let options = (block.options ?? []).map(KitOption.init)
    let picked = model.picked(block)
    switch block.kind {
    case .segment:
      SegmentControl(options: options, picked: picked.first, label: block.label) {
        model.pick($0, in: block)
      }
    case .quiz: QuizView(block: block)
    case .answers:
      KitGroup(title: block.label) {
        VStack(spacing: 0) {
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

  /// Wishes are counted by the kit: "4 of 5 kept".
  private func kept(_ options: [KitOption]) -> String? {
    let wishes = options.filter { $0.state != nil }
    guard !wishes.isEmpty else { return nil }
    return KitWords.kept(wishes.count { $0.state == .kept }, of: wishes.count)
  }
}

struct KitOption: Identifiable {
  let id: RowId
  let title: String
  let state: ChoiceOption.State?

  init(_ option: ChoiceOption) {
    id = option.id ?? option.title
    title = option.title
    state = option.state
  }
}

extension KitModel {
  func picked(_ block: ChoiceBlock) -> [RowId] {
    guard case .array(let values) = standing[block.id] else { return [] }
    return values.compactMap(\.said)
  }

  func pick(_ option: RowId, in block: ChoiceBlock) {
    move(to: Rules.chosen(block, state: standing, option: option))
  }
}

/// Short words on capsules that flow over as many lines as they need.
private struct Chips: View {
  let options: [KitOption]
  let picked: Set<RowId>
  let pick: (RowId) -> Void
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Sentence(gap: Space.s, line: KitSize.chip + Space.s) {
      ForEach(options) { option in
        let isOn = picked.contains(option.id)
        if option.state == nil {
          Button {
            pick(option.id)
          } label: {
            Chip(option: option, isOn: isOn)
          }
          .buttonStyle(RowStyle()).target(drawn: KitSize.chip)
          .accessibilityAddTraits(isOn ? .isSelected : [])
        } else {
          Chip(option: option, isOn: false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: option.title))
            .accessibilityValue(
              Text(verbatim: option.state == .broken ? KitWords.broken : KitWords.holds))
        }
      }
    }
    .padding(.vertical, -Space.xs)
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

/// One of up to five short words on a common capsule.
struct SegmentControl: View {
  let options: [KitOption]
  let picked: RowId?
  let label: String?
  let pick: (RowId) -> Void
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    if size.isAccessibilitySize {
      VStack(spacing: 0) { each(isWide: true) }
        .background(Tint.fillSoft, in: .kit(KitCorner.note))
    } else {
      HStack(spacing: 0) { each(isWide: false) }
        .padding(KitSpace.segment)
        .background(Tint.fill, in: .capsule)
        .frame(maxWidth: Size.target == Size.pointer ? KitSize.segmentWidest : .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: label ?? ""))
        .animation(Motion.unless(reduceMotion), value: picked)
    }
  }

  private func each(isWide: Bool) -> some View {
    ForEach(options) { option in
      let isOn = option.id == picked
      Button {
        pick(option.id)
      } label: {
        Text(verbatim: option.title).letters(.chip).lineLimit(isWide ? nil : 1)
          .foregroundStyle(isOn ? Tint.ink : Tint.text2)
          .frame(maxWidth: .infinity, minHeight: KitSize.segment - KitSpace.segment * 2)
          .padding(.vertical, isWide ? Space.s : 0)
          .background {
            if isOn, !isWide { SegmentThumb() }
            if isOn, isWide { Tint.fill.clipShape(.kit(KitCorner.note)) }
          }
          .contentShape(.rect)
      }
      .buttonStyle(RowStyle()).target(drawn: KitSize.segment)
      .accessibilityAddTraits(isOn ? .isSelected : [])
    }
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
          Text(verbatim: question.title).letters(.small).foregroundStyle(Tint.text2).wraps()
            .accessibilityAddTraits(.isHeader)
          VStack(spacing: 0) {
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
      words: { Text(verbatim: isOver ? KitWords.again : KitWords.next) })
  }
}
