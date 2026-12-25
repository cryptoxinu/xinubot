import SwiftUI

/// The key, this once: 14 groups to write down, and the same as a code.
struct RecoveryKeyView: View {
  let key: RecoveryKey
  let fault: String?
  let done: () -> Void

  private let columns = Array(
    repeating: GridItem(.fixed(88), spacing: 6, alignment: .leading), count: 4)

  var body: some View {
    Page(
      title: "Write this down",
      line: "It opens your backups when this Mac is gone. It is shown once and kept nowhere.",
      fault: fault
    ) {
      HStack(alignment: .top, spacing: 24) {
        LazyVGrid(columns: columns, alignment: .leading, spacing: 14) {
          ForEach(Array(key.groups.enumerated()), id: \.offset) { index, group in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("\(index + 1)").font(.footnote.monospacedDigit()).foregroundStyle(Ink.text2)
                .frame(minWidth: 16, alignment: .trailing)
              Text(group).font(.title3.weight(.semibold).monospaced())
                .lineLimit(1).fixedSize().speechSpellsOutCharacters()
            }
            .accessibilityElement(children: .combine)
          }
        }
        if let code = Code.picture(key.code) {
          Image(decorative: code, scale: 1).interpolation(.none).resizable()
            .frame(width: 112, height: 112).padding(8).background(
              .white, in: .rect(cornerRadius: 12)
            )
            .accessibilityLabel("The same key as a code")
        }
      }
      .padding(16)
      .background(Ink.fillSoft, in: .rect(cornerRadius: 22))
    } actions: {
      Button("I Have It on Paper", action: done).buttonStyle(PillStyle())
    }
  }
}

/// Three groups from the paper.
struct TypeBackView: View {
  @Bindable var model: BackupModel
  let groups: [Int]

  var body: some View {
    Page(title: "Now from your paper", line: "Three of the 14 groups.", fault: model.fault) {
      HStack(spacing: 16) {
        ForEach(Array(groups.enumerated()), id: \.element) { index, group in
          VStack(alignment: .leading, spacing: 6) {
            Text("Group \(group + 1)").font(.subheadline).foregroundStyle(Ink.text2)
            KeyField(label: "Group \(group + 1)", hint: "", text: $model.answers[index])
          }
        }
      }
    } actions: {
      Button("Start Backing Up") { Task { await model.check() } }
        .buttonStyle(PillStyle())
        .disabled(model.answers.contains { RecoveryKey.plain($0).count < 4 })
        .keyboardShortcut(.defaultAction)
      Button("Show It Again") { model.showAgain() }.buttonStyle(WordStyle())
    }
  }
}

/// The drill: the paper is still there, and what it opens is whole.
struct TryKeyView: View {
  let model: BackupModel
  @Bindable var key: KeyForm
  let newKey: () -> Void

  var body: some View {
    Page(
      title: "Is the paper still good?",
      line: "Type the key from it. The whole backup is opened once, and nothing here changes.",
      fault: model.fault
    ) {
      KeyField(label: "Recovery key", hint: "14 groups of four", text: $key.typed)
    } actions: {
      Button("Try My Key") { Task { await model.tryKey() } }
        .buttonStyle(PillStyle())
        .disabled(!key.isComplete)
        .keyboardShortcut(.defaultAction)
      Button("The Paper Is Lost…", action: newKey).buttonStyle(WordStyle())
      Button("Not Now") { model.leaveKey() }.buttonStyle(WordStyle())
    }
  }
}

struct KeyField: View {
  let label: String
  let hint: String
  @Binding var text: String

  var body: some View {
    TextField(label, text: $text, prompt: Text(hint), axis: .vertical)
      .labelsHidden()
      .textFieldStyle(.plain)
      .font(.title3.monospaced())
      .autocorrectionDisabled()
      .writingToolsBehavior(.disabled)
      .padding(.horizontal, 14)
      .padding(.vertical, 9)
      .background(Ink.fillSoft, in: .rect(cornerRadius: 18))
  }
}
