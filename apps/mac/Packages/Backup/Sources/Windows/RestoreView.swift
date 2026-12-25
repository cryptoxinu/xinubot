import SwiftUI

/// From a backup back to a running Xinu Bot: one question at a time.
struct RestoreView: View {
  @Bindable var flow: RestoreFlow
  let anotherFolder: () -> Void

  var body: some View {
    switch flow.stage {
    case .choose(let found):
      // The key goes when the window is left. Then it is asked for again.
      if flow.asksForOldHost && flow.key.isComplete { oldHost } else { choose(found) }
    case .preparing:
      Page(title: "Getting this Mac ready") {
      } actions: {
      }
    case .underWay(let stopped, let doing): underWay(stopped, doing)
    case .report(let report): read(report)
    case .none: EmptyView()
    }
  }

  private func choose(_ found: FoundBackups) -> some View {
    Page(title: "Bring Xinu Bot back", line: "Type the key from your paper.", fault: flow.fault) {
      KeyField(label: "Recovery key", hint: "14 groups of four", text: $flow.key.typed)
      HStack(spacing: 6) {
        Text("As it was")
        Menu(flow.set.map { Self.when($0.at) } ?? "") {
          ForEach(found.sets) { set in Button(Self.when(set.at)) { flow.set = set } }
        }
        .menuStyle(.button).buttonStyle(PillStyle(kind: .pale)).fixedSize()
        .accessibilityLabel("The backup to take")
      }
    } actions: {
      Button("Continue") { flow.goOn() }
        .buttonStyle(PillStyle())
        .disabled(!flow.key.isComplete || flow.set == nil)
        .keyboardShortcut(.defaultAction)
      Button("Another Folder…", action: anotherFolder).buttonStyle(WordStyle())
      Button("Cancel") { flow.leave() }.buttonStyle(WordStyle())
    }
  }

  /// No machine can see this, so its owner says it.
  private var oldHost: some View {
    Page(
      title: "Is the old Mac gone?",
      line:
        "Stop Xinu Bot there, erase that Mac, or be sure that it is lost. Two at once would both act for you."
    ) {
    } actions: {
      Button("It Is Gone, Restore") {
        flow.isOldHostGone = true
        Task { await flow.begin() }
      }
      .buttonStyle(PillStyle())
      Button("Not Yet") { flow.goBack() }.buttonStyle(WordStyle())
    }
  }

  @ViewBuilder private func underWay(_ stopped: String?, _ doing: String) -> some View {
    let lost = flow.lostFiles()
    if stopped != nil, !lost.isEmpty {
      without(lost)
    } else if let stopped {
      let older = flow.olderSet()
      Page(title: "The restore has stopped", line: stopped, fault: flow.fault) {
      } actions: {
        Button("Try Again") { Task { await flow.tryAgain() } }.buttonStyle(PillStyle())
        if let older {
          Button("Use the Backup from \(Self.when(older.at))…") {
            Task { await flow.take(older: older) }
          }
          .buttonStyle(WordStyle())
        }
      }
    } else {
      Page(
        title: "Bringing Xinu Bot back",
        line: "\(doing) It goes on by itself, also after a restart. Leave the disk connected."
          .trimmingCharacters(in: .whitespaces)
      ) {
      } actions: {
      }
    }
  }

  /// Everything else is whole, so this is the one thing to decide.
  private func without(_ lost: [LostFile]) -> some View {
    Page(
      title: lost.count == 1 ? "One file is damaged" : "\(lost.count) files are damaged",
      line: "Everything else in this backup is whole.", fault: flow.fault
    ) {
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          ForEach(lost) { file in
            VStack(alignment: .leading, spacing: 2) {
              Text(file.title).lineLimit(1).truncationMode(.middle)
              Text(file.line).font(.subheadline).foregroundStyle(Ink.text2).lineLimit(1)
            }
            .accessibilityElement(children: .combine)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .scrollBounceBehavior(.basedOnSize)
      .frame(maxHeight: 220)
    } actions: {
      Button(lost.count == 1 ? "Go On Without It…" : "Go On Without Them…") {
        Task { await flow.goOn(without: lost) }
      }
      .buttonStyle(PillStyle())
      Button("Try Again") { Task { await flow.tryAgain() } }.buttonStyle(WordStyle())
      if let older = flow.olderSet() {
        Button("Use the Backup from \(Self.when(older.at))…") {
          Task { await flow.take(older: older) }
        }
        .buttonStyle(WordStyle())
      }
    }
  }

  private func read(_ report: RestoreReport) -> some View {
    Page(
      title: "Xinu Bot is back",
      line: "As it was \(BackupModel.day(report.setAt)). It is paused, and nothing was sent.",
      fault: flow.fault
    ) {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(report.lines) { line in
          HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: line.symbol).frame(width: 20).accessibilityHidden(true)
            Text(line.text)
          }
          .accessibilityElement(children: .combine)
        }
      }
    } actions: {
      Button("I Have Read This") { Task { await flow.accept(report) } }.buttonStyle(PillStyle())
    }
  }

  static func when(_ date: Date) -> String {
    date.formatted(date: .abbreviated, time: .shortened)
  }
}
