import Look
import SwiftUI
import XinuCards

/// Something that can be done with a row, on the row and in the menu of a listener.
struct DayAct: Identifiable {
  let id: String
  let words: String
  var isOn = true
  let perform: () -> Void
}

/// One row of the day: what it is, why it is there and when, with at most two answers and one button for the rest. For a
/// listener it is one thing, and its answers are its actions.
struct DayRow<Picture: View>: View {
  let id: String
  let title: String
  var line: String?
  var time: String?
  var acts: [DayAct] = []
  var more: [DayAct] = []
  var mark: TodayModel.Mark?
  /// Nil: there is nothing behind it.
  var open: (() -> Void)?
  @ViewBuilder let picture: Picture
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    VStack(alignment: .leading, spacing: Space.tight) {
      if let open {
        Button(action: open) { head }.buttonStyle(RowStyle())
      } else {
        head
      }
      if hasFoot {
        foot.padding(.leading, textSize.isAccessibilitySize ? 0 : Size.tile + Space.card)
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .frame(minHeight: Size.row)
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: spoken))
    .accessibilityAddTraits(open == nil ? [] : .isButton)
    .accessibilityAction { open?() }
    .accessibilityActions {
      ForEach((shown + more).filter(\.isOn)) { act in Button(act.words, action: act.perform) }
    }
    .accessibilityIdentifier(id)
  }

  private var isOver: Bool { mark?.isOver == true }
  private var shown: [DayAct] { isOver ? [] : acts }
  private var hasFoot: Bool { mark != nil || !acts.isEmpty || !more.isEmpty }

  private var head: some View {
    HStack(alignment: .top, spacing: Space.card) {
      if !textSize.isAccessibilitySize { picture }
      Abreast(alignment: .firstTextBaseline, spacing: Space.card) {
        VStack(alignment: .leading, spacing: 0) {
          Text(MarkedText.attributed(title)).exactly().font(Letters.message.medium)
            .foregroundStyle(isOver ? Tint.text2 : Tint.ink)
          if let line, !line.isEmpty {
            Text(MarkedText.attributed(line)).exactly().font(Letters.second)
              .foregroundStyle(Tint.text2)
          }
        }
        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        if let time {
          Text(verbatim: time).font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .frame(minHeight: Size.tile)
    }
  }

  private var foot: some View {
    Abreast(alignment: .center, spacing: Space.l) {
      if let mark { words(mark).font(Letters.small) }
      ForEach(shown) { act in
        WordButton(.ink, id: act.id, action: act.perform) { Text(verbatim: act.words) }
          .disabled(!act.isOn)
      }
      if !more.isEmpty, !isOver {
        WordMenu(id: "\(id).more") {
          ForEach(more) { act in Button(act.words, action: act.perform) }
        } words: {
          Image(systemName: "ellipsis")
        }
      }
    }
  }

  @ViewBuilder private func words(_ mark: TodayModel.Mark) -> some View {
    switch mark {
    case .said(let words), .waits(let words):
      Text(verbatim: words).foregroundStyle(Tint.text2)
    case .refused(let words): Text(verbatim: words).foregroundStyle(Tint.danger)
    }
  }

  private var spoken: String {
    let state =
      switch mark {
      case .said(let words), .waits(let words), .refused(let words): words
      case nil: ""
      }
    return [title, line ?? "", time ?? "", state].filter { !$0.isEmpty }.joined(separator: ", ")
  }
}
