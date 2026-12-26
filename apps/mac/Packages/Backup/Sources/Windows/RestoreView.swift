import SwiftUI

/// From a backup back to a running Xinu Bot: one question at a time.
struct RestoreView: View {
  @Bindable var flow: RestoreFlow
  /// Opens the panel. True: for the restore that is under way.
  let folder: (Bool) -> Void

  var body: some View {
    switch flow.stage {
    case .choose(let found):
      // The key goes when the window is left. Then it is asked for again.
      if flow.asksForOldHost && (flow.hasKey(for: found) || flow.key.isComplete) {
        oldHost
      } else {
        choose(found)
      }
    case .preparing:
      Page(title: "Getting this Mac ready") {
      } actions: {
      }
    case .underWay(let title, let line):
      Page(title: title, line: line) {
      } actions: {
      }
    case .stopped(let stop):
      if flow.asksToLeave && stop.mayLeave { leave(stop) } else { stopped(stop) }
    case .report(let report): read(report)
    case .none: EmptyView()
    }
  }

  private func choose(_ found: FoundBackups) -> some View {
    let hasKey = flow.hasKey(for: found)
    return Page(
      title: "Bring Xinu Bot back", line: hasKey ? nil : "Type the key from your paper.",
      fault: flow.fault
    ) {
      if !hasKey {
        KeyField(label: "Recovery key", hint: "14 groups of four", text: $flow.key.typed)
      }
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
        .disabled(!(hasKey || flow.key.isComplete) || flow.set == nil || flow.isReading)
        .keyboardShortcut(.defaultAction)
      Button("Another Folder…") { folder(false) }.buttonStyle(WordStyle())
      Button("Cancel") { flow.leave() }.buttonStyle(WordStyle())
    }
  }

  /// No machine can see this, so its owner says it.
  private var oldHost: some View {
    Page(
      title: flow.replaces ? "Does another Mac run it too?" : "Is the old Mac gone?",
      line: flow.replaces
        ? "If so, stop Xinu Bot there first: two at once would both act for you. What is on this Mac now is put aside, not deleted."
        : "Stop Xinu Bot there, erase that Mac, or be sure that it is lost. Two at once would both act for you."
    ) {
    } actions: {
      Button(flow.replaces ? "No Other Mac, Restore…" : "It Is Gone, Restore…") {
        flow.isOldHostGone = true
        Task { await flow.begin() }
      }
      .buttonStyle(PillStyle())
      Button("Not Yet") { flow.goBack() }.buttonStyle(WordStyle())
    }
  }

  /// "Try Again" stands first: a disk that is connected again needs nothing else.
  private func stopped(_ stop: RestoreFlow.Stop) -> some View {
    Page(title: title(stop), line: line(stop), fault: flow.fault) {
      if !stop.files.isEmpty { list(stop.files) }
    } actions: {
      Button("Try Again") { Task { await flow.tryAgain() } }.buttonStyle(PillStyle())
      if !stop.files.isEmpty {
        Button(stop.files.count == 1 ? "Go On Without It…" : "Go On Without Them…") {
          Task { await flow.goOn(without: stop.files) }
        }
        .buttonStyle(WordStyle())
      }
      if let older = stop.older {
        Button("Use the Backup from \(Self.when(older.at))…") {
          Task { await flow.take(older: older) }
        }
        .buttonStyle(WordStyle())
      }
    } rest: {
      if stop.mayMove {
        Button("Another Folder…") { folder(true) }.buttonStyle(WordStyle())
      }
      if stop.mayLeave {
        Button("Stop Restoring…") { flow.asksToLeave = true }.buttonStyle(WordStyle())
      }
    }
  }

  private func title(_ stop: RestoreFlow.Stop) -> String {
    let unread = stop.files.count { $0.unread == true }
    return switch (stop.files.count, unread) {
    case (0, _): stop.title
    case (1, 0): "One file is damaged"
    case (let all, 0): "\(all) files are damaged"
    case (_, 1): "One file cannot be read right now"
    default: "\(unread) files cannot be read right now"
    }
  }
  private func line(_ stop: RestoreFlow.Stop) -> String {
    if stop.files.isEmpty { return stop.line }
    return stop.files.contains { $0.unread == true }
      ? "\(stop.files.count == 1 ? "It" : "They") may well be whole. Connect the disk again, or look for a question of macOS on this screen."
      : "Everything else in this backup is whole."
  }

  private func list(_ files: [LostFile]) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 12) {
        ForEach(files) { file in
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
  }

  /// What it goes back to, before anybody signs.
  private func leave(_ stop: RestoreFlow.Stop) -> some View {
    Page(
      title: "Stop restoring?",
      line: stop.before.map {
        "This Mac goes back to how it was before the restore, on \(Self.when($0)). The backup stays as it is."
      } ?? "This Mac starts with an empty Xinu Bot. The backup stays as it is.",
      fault: flow.fault
    ) {
    } actions: {
      Button("Stop Restoring…") { Task { await flow.giveUp() } }.buttonStyle(PillStyle())
      Button("Not Now") { flow.asksToLeave = false }.buttonStyle(WordStyle())
    }
  }

  private func read(_ report: RestoreReport) -> some View {
    Page(
      title: report.isWayBack ? "Xinu Bot is back at the version before" : "Xinu Bot is back",
      line: report.isWayBack
        ? "Your data is as it was \(BackupModel.day(report.setAt)). This Mac could not follow by itself. Until you "
          + "have read this, nothing that you sign on your iPhone works."
        : "As it was \(BackupModel.day(report.setAt)). What came after that is gone, and your iPhone can show "
          + "how much. It is paused, and nothing was sent.",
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
