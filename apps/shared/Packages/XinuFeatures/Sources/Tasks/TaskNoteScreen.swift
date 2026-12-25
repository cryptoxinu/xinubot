import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// One of the things a bot can do, as a note: when, how, and its earlier versions. Nothing in it is a field.
struct TaskNoteScreen<Close: View>: View {
  let model: CanDoModel
  let task: Slug
  let name: String
  let back: () -> Void
  @ViewBuilder let close: Close

  private var note: TaskNote? { model.notes[task] }

  var body: some View {
    Group {
      if let note {
        page(note)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .safeAreaBar(edge: .top, spacing: 0) {
      HeaderBar {
        RoundButton("Back", "chevron.left", id: "task.back", action: back)
      } trailing: {
        close
      }
      .padding(.top, Space.l).padding(.bottom, Space.tight)
    }
    .background(Tint.canvas)
    .task { await model.read(task) }
    .accessibilityElement(children: .contain).accessibilityIdentifier("task.note")
  }

  private func page(_ note: TaskNote) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        VStack(alignment: .leading, spacing: Space.xs) {
          Text(note.title).titleLetters().accessibilityAddTraits(.isHeader)
          Text(TaskWords.origin(note, bot: name, now: .now)).font(Letters.second)
            .foregroundStyle(Tint.text2)
            .accessibilityIdentifier("task.origin")
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.l)
        Text(MarkedText.attributed("\(note.when):")).font(Letters.note)
          .padding(.horizontal, Space.page).padding(.bottom, Space.s)
        lines(note, note.lines.filter { $0.part != .asks }, numbered: true)
        let asks = note.lines.filter { $0.part == .asks }
        if !asks.isEmpty {
          GroupLabel("\(TaskWords.gives)")
          lines(note, asks, numbered: false)
        }
        if !note.earlier.isEmpty {
          GroupLabel("\(TaskWords.earlier)")
          ForEach(note.earlier, id: \.version) { version in
            EarlierRow(version: version) { Task { await model.bringBack(version, of: task) } }
          }
        }
      }
      .foregroundStyle(Tint.ink)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.bottom, Space.xl)
    }
    .swipeActionsContainer()
    .safeAreaInset(edge: .bottom) {
      StepButtons {
        Pill(.pale, size: .large, id: "task.tell") {
          model.say(about: note)
        } words: {
          Text(TaskWords.tell(name))
        }
      }
      .padding(.bottom, Space.s)
    }
  }

  private func lines(_ note: TaskNote, _ lines: [TaskLine], numbered: Bool) -> some View {
    // Only what the last change brought stands out.
    let newest = note.lines.compactMap(\.addedAt).max()
    return ForEach(Array(lines.enumerated()), id: \.element.id) { index, line in
      LineRow(
        line: line, number: numbered ? index + 1 : nil,
        isNew: line.addedAt != nil && line.addedAt == newest
      )
      .swipeActions { remove(line).tint(Tint.danger) }
      .contextMenu { remove(line) }
    }
  }

  private func remove(_ line: TaskLine) -> some View {
    Button(TaskWords.remove, systemImage: "trash", role: .destructive) {
      Task { await model.remove(line, of: task) }
    }
  }
}

private struct LineRow: View {
  let line: TaskLine
  let number: Int?
  let isNew: Bool

  var body: some View {
    Group {
      if isNew, let at = line.addedAt {
        VStack(alignment: .leading, spacing: Space.xs) {
          words
          Text(TaskWords.added(at, now: .now)).font(Letters.small).foregroundStyle(Tint.text2)
        }
        .padding(.horizontal, Space.m).padding(.vertical, Space.ten).ground(.marked)
        .padding(.horizontal, Space.s)
      } else {
        words.padding(.horizontal, Space.page)
      }
    }
    .padding(.vertical, Space.tight)
    .accessibilityElement(children: .combine)
  }

  private var words: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      if let number {
        Text(number, format: .number).monospacedDigit().foregroundStyle(Tint.text2)
      }
      Text(MarkedText.attributed(line.text)).frame(maxWidth: .infinity, alignment: .leading)
    }
    .font(Letters.note)
    .accessibilityIdentifier("task.line")
  }
}

/// An earlier version: its time, what it changed, and the way back to it.
private struct EarlierRow: View {
  let version: TaskEarlier
  let bringBack: () -> Void
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let look =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.s))
      : AnyLayout(HStackLayout(spacing: Space.card))
    look {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(version.what)).font(Letters.message)
        Text(Words.moment(Date(millis: version.at), now: .now)).font(Letters.small)
          .foregroundStyle(Tint.text2)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      QuietAction(.bringBack, id: "task.bring_back", action: bringBack)
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .frame(minHeight: Size.row)
  }
}
