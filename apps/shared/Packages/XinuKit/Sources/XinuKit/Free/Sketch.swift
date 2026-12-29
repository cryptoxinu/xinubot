import Look
import SwiftUI
import XinuProtocol

/// Keep only edits to the placement and caption. A picture still comes from the conversation.
extension KitModel {
  func adjusted(_ item: SketchItem) -> SketchItem {
    guard case .object(let changes) = state[":shape:" + item.id] else { return item }
    var result = item
    func position(_ key: String, _ original: Int) -> Int {
      guard case .integer(let number) = changes[key] else { return original }
      return min(100, max(0, Int(number)))
    }
    result.x = position("x", item.x)
    result.y = position("y", item.y)
    result.size = max(1, position("size", item.size ?? 32))
    result.label = changes["label"]?.text.map { String($0.prefix(160)) } ?? item.label
    return result
  }

  func edit(_ item: SketchItem) {
    var next = state
    next[":shape:" + item.id] = .object([
      "x": .integer(Int64(item.x)), "y": .integer(Int64(item.y)),
      "size": .integer(Int64(item.size ?? 32)), "label": .string(String(item.label.prefix(160))),
    ])
    move(to: next)
  }

  static func localState(_ view: KitView, _ state: KitState) -> KitState {
    var fits = Rules.fitting(view, state)
    for item in view.sketch ?? [] {
      let key = ":shape:" + item.id
      fits[key] = state[key]
    }
    if let digest = view.free?.digest {
      let key = ":page:" + digest
      fits[key] = state[key]
    }
    return fits
  }
}

enum Formula {
  static func typeset(_ input: String) -> String {
    let high = Array("⁰¹²³⁴⁵⁶⁷⁸⁹")
    let low = Array("₀₁₂₃₄₅₆₇₈₉")
    var result = ""
    var text = input[...]
    while let first = text.popFirst() {
      if first == "^" || first == "_", text.first?.isASCII == true, text.first?.isNumber == true {
        while let digit = text.first, digit.isASCII, let n = digit.wholeNumberValue, n < 10 {
          result.append(first == "^" ? high[n] : low[n])
          text.removeFirst()
        }
      } else {
        result.append(first)
      }
    }
    return result
  }
}

struct EditableDrawing: View {
  let items: [SketchItem]
  let model: KitModel
  @State private var selected: String?

  var body: some View {
    let shown = items.map { model.adjusted($0) }
    VStack(alignment: .leading, spacing: Space.m) {
      GeometryReader { geo in
        let area = geo.size
        ZStack(alignment: .topLeading) {
          Path { path in
            for item in shown {
              if let end = shown.first(where: { $0.id == item.to }) {
                path.move(to: point(item, area))
                path.addLine(to: point(end, area))
              }
            }
          }.stroke(Tint.faint, lineWidth: Space.hair)
          ForEach(shown, id: \.id) { item in
            shape(item, area)
              .overlay {
                if selected == item.id { Rectangle().stroke(Tint.ink, lineWidth: Space.hair) }
              }
              .contentShape(.rect)
              .position(point(item, area))
              .onTapGesture { selected = item.id }
              .gesture(
                DragGesture(coordinateSpace: .named("sketch")).onChanged { value in
                  guard area.width > 0, area.height > 0 else { return }
                  selected = item.id
                  var moved = item
                  moved.x = Int((100 * value.location.x / area.width).rounded())
                  moved.y = Int((100 * value.location.y / area.height).rounded())
                  model.edit(moved)
                })
          }
        }.coordinateSpace(name: "sketch")
      }.aspectRatio(1.4, contentMode: .fit).clipped().accessibilityHidden(true)
      Picker(
        "Edit",
        selection: Binding(get: { selected ?? shown.first?.id ?? "" }, set: { selected = $0 })
      ) {
        ForEach(shown, id: \.id) { item in
          Text(verbatim: item.label.isEmpty ? item.id : item.label).tag(item.id)
        }
      }
      if let item = shown.first(where: { $0.id == selected }) ?? shown.first {
        TextField(
          item.kind == .formula ? "Formula" : "Caption",
          text: Binding(
            get: { item.label },
            set: { text in
              var next = item
              next.label = text
              model.edit(next)
            })
        ).font(Letters.note)
        adjust("Horizontal", item, \.x)
        adjust("Vertical", item, \.y)
        adjust(item.kind == .bar ? "Value" : "Size", item, \.size, minimum: 1)
        Button("Reset drawing") {
          model.move(to: model.state.filter { !$0.key.hasPrefix(":shape:") })
        }
      }
    }
  }

  private func point(_ item: SketchItem, _ area: CGSize) -> CGPoint {
    CGPoint(x: area.width * CGFloat(item.x) / 100, y: area.height * CGFloat(item.y) / 100)
  }

  @ViewBuilder private func shape(_ item: SketchItem, _ area: CGSize) -> some View {
    let share = CGFloat(item.size ?? 32) / 100
    let width = max(Size.target, area.width * share)
    let words = Text(verbatim: item.label).font(Letters.small).multilineTextAlignment(.center)
    switch item.kind {
    case .picture:
      if let blob = item.picture {
        BlobPicture(blob: blob).frame(width: width, height: width).overlay(alignment: .bottom) {
          words.background(Tint.fillSoft)
        }
      }
    case .formula:
      Text(verbatim: Formula.typeset(item.label)).font(Letters.note).frame(width: width)
    case .circle:
      Circle().fill(Tint.fillSoft).frame(width: width, height: width).overlay {
        words.padding(Space.s)
      }
    case .bar:
      Rectangle().fill(Tint.faint).frame(width: Size.target, height: area.height * share).overlay {
        words
      }
    default:
      words.padding(Space.s).frame(width: width).background(Tint.fillSoft).clipped(to: .tile)
    }
  }

  private func adjust(_ label: String, _ item: SketchItem, _ key: WritableKeyPath<SketchItem, Int>)
    -> some View
  {
    let bound = Binding<Double>(
      get: { Double(item[keyPath: key]) },
      set: { value in
        var next = item
        next[keyPath: key] = Int(value)
        model.edit(next)
      })
    return control(label, bound, minimum: 0)
  }

  private func adjust(
    _ label: String, _ item: SketchItem, _ key: WritableKeyPath<SketchItem, Int?>, minimum: Double
  ) -> some View {
    let bound = Binding<Double>(
      get: { Double(item[keyPath: key] ?? 32) },
      set: { value in
        var next = item
        next[keyPath: key] = Int(value)
        model.edit(next)
      })
    return control(label, bound, minimum: minimum)
  }

  private func control(_ label: String, _ bound: Binding<Double>, minimum: Double) -> some View {
    HStack {
      Text(verbatim: label)
      Slider(value: bound, in: minimum...100, step: 1).accessibilityLabel(Text(verbatim: label))
      Text(verbatim: "\(Int(bound.wrappedValue))%").monospacedDigit()
    }.font(Letters.small)
  }
}
