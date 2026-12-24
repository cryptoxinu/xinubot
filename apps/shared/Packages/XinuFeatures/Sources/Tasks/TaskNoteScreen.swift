import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// One of the things a bot can do, as a note: when, how, and its earlier versions. Nothing in it is a field.
struct TaskNoteScreen: View {
  let model: CanDoModel
  let task: Slug
  let name: String

  private var note: TaskNote? { model.notes[task] }

  var body: some View {
    Group {
      if let note {
        page(note)
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .background(Tint.canvas)
    .navigationTitle(note?.title ?? "")
    .task { await model.read(task) }
    .accessibilityElement(children: .contain).accessibilityIdentifier("task.note")
  }

  private func page(_ note: TaskNote) -> some View {
    List {
      Section {
        Text(TaskWords.origin(note, bot: name, now: .now)).font(Letters.text)
          .foregroundStyle(Tint.quiet)
          .accessibilityIdentifier("task.origin")
        Text(MarkedText.attributed("\(note.when):"))
        lines(note, note.lines.filter { $0.part != .asks }, numbered: true)
      }
      .listRowSeparator(.hidden)
      let asks = note.lines.filter { $0.part == .asks }
      if !asks.isEmpty {
        Section(TaskWords.gives) { lines(note, asks, numbered: false) }.listRowSeparator(.hidden)
      }
      if !note.earlier.isEmpty {
        Section(TaskWords.earlier) {
          ForEach(note.earlier, id: \.version) { version in
            EarlierRow(version: version) {
              Task { await model.bringBack(version, of: task) }
            }
          }
        }
      }
    }
    .listStyle(.plain)
    .safeAreaInset(edge: .bottom) {
      QuietButton(.page, id: "task.tell") {
        model.say(about: note)
      } words: {
        Text(TaskWords.tell(name))
      }
      .padding(.horizontal, Space.xl).padding(.vertical, Space.m)
      .frame(maxWidth: Size.reading)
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
      .swipeActions { remove(line) }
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
    if isNew, let at = line.addedAt {
      VStack(alignment: .leading, spacing: Space.xs) {
        words
        Text(TaskWords.added(at, now: .now)).font(Letters.label).foregroundStyle(Tint.quiet)
      }
      .padding(Space.m).ground(.block)
      .accessibilityElement(children: .combine)
    } else {
      words.accessibilityElement(children: .combine)
    }
  }

  private var words: some View {
    HStack(alignment: .firstTextBaseline, spacing: Space.s) {
      if let number {
        Text(number, format: .number).monospacedDigit().foregroundStyle(Tint.quiet)
      }
      Text(MarkedText.attributed(line.text)).frame(maxWidth: .infinity, alignment: .leading)
    }
    .accessibilityIdentifier("task.line")
  }
}

/// An earlier version: its time, what it changed, and the way back to it.
private struct EarlierRow: View {
  let version: TaskEarlier
  let bringBack: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    let look =
      typeSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: Space.s))
      : AnyLayout(HStackLayout(spacing: Space.m))
    look {
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(version.what))
        Text(Words.moment(Date(millis: version.at), now: .now)).font(Letters.label)
          .foregroundStyle(Tint.quiet)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .accessibilityElement(children: .combine)
      QuietButton(.line, id: "task.bring_back", action: bringBack) { Text(TaskWords.bringBack) }
    }
    .frame(minHeight: Size.touch)
  }
}
