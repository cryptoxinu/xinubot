import Look
import SwiftUI
import XinuProtocol

/// A value on a scale, with the words for where it stands.
struct SliderView: View {
  let block: SliderBlock
  @Environment(KitModel.self) private var model
  @Environment(\.layoutDirection) private var direction

  private var value: Double {
    min(max(model.state[block.id]?.double ?? block.value, block.min), block.max)
  }
  private var share: Double {
    block.max > block.min ? (value - block.min) / (block.max - block.min) : 0
  }

  var body: some View { WithClock { clock in control(block.said(value, clock)) } }

  private func control(_ said: String) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Sides {
        Text(verbatim: block.label).letters(.control).foregroundStyle(Tint.ink)
          .frame(maxWidth: .infinity, alignment: .leading)
      } note: {
        Text(verbatim: said).letters(.controlValue).foregroundStyle(Tint.text2)
      }
      track
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: block.label))
    .accessibilityValue(Text(verbatim: said))
    .accessibilityAdjustableAction { way in
      move(to: value + (way == .increment ? step : -step))
    }
  }

  private var track: some View {
    GeometryReader { place in
      let across = place.size.width - KitSize.thumb
      ZStack(alignment: .leading) {
        Capsule().fill(Tint.fill).frame(height: KitSize.track)
        Capsule().fill(Tint.ink)
          .frame(width: KitSize.thumb / 2 + across * share, height: KitSize.track)
        SliderThumb().offset(x: across * share)
      }
      .frame(maxHeight: .infinity)
      .contentShape(.rect)
      .gesture(
        DragGesture(minimumDistance: 0).onChanged { drag in
          let along =
            direction == .rightToLeft ? place.size.width - drag.location.x : drag.location.x
          let to = (along - KitSize.thumb / 2) / max(across, 1)
          move(to: block.min + (block.max - block.min) * min(max(to, 0), 1))
        })
    }
    .frame(height: KitSize.thumb).target(drawn: KitSize.thumb)
    .padding(.bottom, KitSpace.slider)
  }

  private var step: Double {
    if let step = block.step, step > 0 { return step }
    return (block.max - block.min) / 20
  }

  private func move(to next: Double) { model.set(block.id, to: .number(next)) }
}

extension SliderBlock {
  /// "matters a lot", "6 of 10" or "20 EUR".
  func said(_ value: Double, _ clock: Clock) -> String {
    Rules.word(self, value) ?? clock.amount(value, unit: unit)
  }
}

/// A small whole number between a minus and a plus.
struct StepperView: View {
  let block: StepperBlock
  @Environment(KitModel.self) private var model

  private var value: Int { model.state[block.id]?.double.map(Rules.whole) ?? block.value }

  var body: some View {
    HStack(spacing: Space.m) {
      Text(verbatim: block.label).letters(.control).foregroundStyle(Tint.ink)
        .frame(maxWidth: .infinity, alignment: .leading)
      HStack(spacing: 0) {
        side("minus", KitWords.less, -1).disabled(value <= block.min ?? .min)
        Text(verbatim: [String(value), block.unit].compactMap(\.self).joined(separator: " "))
          .letters(.controlNumber).foregroundStyle(Tint.ink).lineLimit(1)
          .frame(minWidth: KitSize.stepNumber)
        side("plus", KitWords.more, 1).disabled(value >= block.max ?? .max)
      }
      .background(Tint.fill, in: .capsule)
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: block.label))
    .accessibilityValue(Text(verbatim: "\(value) \(block.unit ?? "")"))
    .accessibilityAdjustableAction { set(value + ($0 == .increment ? 1 : -1)) }
  }

  private func side(_ symbol: String, _ words: String, _ by: Int) -> some View {
    Button {
      set(value + by)
    } label: {
      Image(systemName: symbol).font(KitSymbol.step).foregroundStyle(Tint.ink)
        .frame(width: KitSize.stepSide, height: Size.pill).contentShape(.rect)
    }
    .buttonStyle(RowStyle()).target(drawn: Size.pill).accessibilityLabel(Text(verbatim: words))
  }

  private func set(_ next: Int) {
    model.set(block.id, to: .integer(Int64(next)))
  }
}

/// One of many, or a date: words with a pill among them that opens the system's own menu.
struct PickerView: View {
  let block: PickerBlock
  @Environment(KitModel.self) private var model
  @State private var isPicking = false

  private var value: String? { model.state[block.id]?.said ?? block.value }

  var body: some View {
    WithClock { clock in
      Sentence(gap: Space.tight, line: Size.touch) {
        Text(verbatim: block.label).letters(.sentence).foregroundStyle(Tint.ink)
        if block.kind == .date { date(clock) } else { one }
      }
    }
  }

  private var one: some View {
    let options = (block.options ?? []).map(KitOption.init)
    let title = options.first { $0.id == value }?.title ?? KitWords.choose
    return InlinePill(title, id: "kit.pick.\(block.id)") {
      ForEach(options) { option in
        Button {
          model.set(block.id, to: .string(option.id))
        } label: {
          if option.id == value {
            Label {
              Text(verbatim: option.title)
            } icon: {
              Image(systemName: "checkmark")
            }
          } else {
            Text(verbatim: option.title)
          }
        }
      }
    }
  }

  private func date(_ clock: Clock) -> some View {
    let day = value.flatMap { clock.stamp($0).date }
    return Button {
      isPicking = true
    } label: {
      InlineWords(title: day.map(clock.fullDay) ?? KitWords.choose)
    }
    .buttonStyle(RowStyle()).accessibilityIdentifier("kit.pick.\(block.id)")
    .popover(isPresented: $isPicking) {
      DatePicker(
        selection: Binding(
          get: { day ?? clock.today },
          set: {
            model.set(block.id, to: .string(clock.key($0)))
            isPicking = false
          }), displayedComponents: .date
      ) { Text(verbatim: block.label) }
      .datePickerStyle(.graphical).labelsHidden().padding(Space.l)
      .frame(minWidth: KitSize.panelFirstColumn)
      .presentationCompactAdaptation(.popover)
    }
  }
}

/// Words that the owner types: never masked, never filled in by the system.
struct FieldView: View {
  let block: FieldBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitIsPicture) private var isPicture

  private var text: String { model.state[block.id]?.said ?? block.value ?? "" }

  var body: some View {
    VStack(alignment: .leading, spacing: KitSpace.heading) {
      Text(verbatim: block.label).letters(.control).foregroundStyle(Tint.ink)
        .accessibilityHidden(true)
      if isPicture {
        Text(verbatim: text.isEmpty ? block.placeholder ?? " " : text).font(Letters.message)
          .foregroundStyle(text.isEmpty ? Tint.text2 : Tint.ink)
          .frame(
            maxWidth: .infinity, minHeight: block.lines == .few ? KitSize.fieldFew : nil,
            alignment: .topLeading
          ).entryLook()
      } else {
        field.font(Letters.message).entryLook()
          .accessibilityLabel(Text(verbatim: block.label))
      }
    }
  }

  private var field: some View {
    let words = Binding(
      get: { text }, set: { model.set(block.id, to: .string(String($0.prefix(4000)))) })
    let prompt = Text(verbatim: block.placeholder ?? "")
    return TextField(
      text: words, prompt: prompt, axis: block.lines == .few ? .vertical : .horizontal
    ) { Text(verbatim: block.label) }
    .lineLimit(block.lines == .few ? 3...8 : 1...1)
    .textContentType(nil).autocorrectionDisabled(false)
  }
}
