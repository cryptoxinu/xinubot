import AppKit
import HelperCore
import SwiftUI
import UniformTypeIdentifiers
import XinuProtocol

public struct BackupWindow: View {
  private enum Purpose { case backUp, newKey, restore, move }

  @Bindable private var model: BackupModel
  @State private var purpose: Purpose?
  @State private var showsLosses = false

  public init(model: BackupModel) { self.model = model }

  public var body: some View {
    ScrollView { page.padding(32) }
      .scrollBounceBehavior(.basedOnSize)
      .frame(minWidth: 560, minHeight: 380)
      .background(Ink.canvas)
      .background(UnseenWindow())
      .task {
        while !Task.isCancelled {
          await model.look()
          try? await Task.sleep(for: .seconds(3))
        }
      }
      .onDisappear { model.forget() }
      .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) {
        _ in
        model.restore.key.clear()
        model.drill.clear()
      }
      .onReceive(
        DistributedNotificationCenter.default().publisher(
          for: .init("com.apple.screenIsLocked"))
      ) { _ in model.forget(saying: true) }
      .fileImporter(
        isPresented: .init(get: { purpose != nil }, set: { if !$0 { purpose = nil } }),
        allowedContentTypes: [.folder]
      ) { [purpose] result in
        guard let folder = try? result.get() else { return }
        switch purpose {
        case .backUp: Task { await model.choose(folder) }
        case .newKey: Task { await model.choose(folder, isPaperLost: true) }
        case .restore: Task { await model.restore.open(folder) }
        case .move: Task { await model.restore.move(to: folder) }
        case nil: break
        }
      }
  }

  @ViewBuilder private var page: some View {
    if model.restore.stage != .none {
      RestoreView(flow: model.restore, folder: { purpose = $0 ? .move : .restore })
    } else {
      switch model.stage {
      case .checking: Color.clear.frame(height: 1)
      case .start: start
      case .confirm(let choice): confirm(choice)
      case .write(let key):
        RecoveryKeyView(key: key, fault: model.fault) { model.wroteItDown() }
      case .typeBack(_, let groups): TypeBackView(model: model, groups: groups)
      case .kept: kept
      case .tryKey: TryKeyView(model: model, key: model.drill) { purpose = .newKey }
      }
    }
  }

  private var fault: String? { model.fault ?? model.restore.fault }

  private var start: some View {
    Page(
      title: model.waitsForKey ? "Waiting for their recovery key" : "Keep a copy off this Mac",
      line: model.waitsForKey
        ? "The folder is chosen. The first backup is made once the person has made their key on their own device."
        : model.isHosted
          ? "Every night, sealed with a key that only the person has. They make it on their own device."
          : "Every night, sealed with a key that only you have. An external disk is best.",
      fault: fault
    ) {
      ForEach(model.kept) { aside($0) }
    } actions: {
      Button("Choose a Folder…") { purpose = .backUp }.buttonStyle(PillStyle())
      if !model.isHosted {
        Button("Restore from a Backup…") { purpose = .restore }.buttonStyle(WordStyle())
      }
    }
    .disabled(model.restore.isReading)
  }

  private func showsKey(_ choice: BackupModel.Choice) -> Bool { choice.isNewKey && !model.isHosted }

  /// What the choice means, before anything is signed.
  private func confirm(_ choice: BackupModel.Choice) -> some View {
    Page(
      title: showsKey(choice) ? "Get paper and a pen" : "Back up to \(choice.name)?",
      line: showsKey(choice)
        ? "Your recovery key comes next: 14 groups to write down. Close screen sharing and recordings first."
        : nil,
      fault: model.fault
    ) {
      if choice.isPaperLost {
        Text(
          "The new key opens what your bots keep for you only after your next Face ID or Touch ID on one of your devices. If the old paper turns up, keep it until then."
        )
      }
      if let before = choice.before {
        Text(
          "The backups in \(before) stay there. What you delete from now on is not deleted in them."
        )
      }
    } actions: {
      Button(showsKey(choice) ? "Show the Key…" : "Use This Folder…") {
        Task { await model.confirmChoice() }
      }
      .buttonStyle(PillStyle())
      Button("Not Now") { model.leaveChoice() }.buttonStyle(WordStyle())
    }
  }

  private var kept: some View {
    Page(title: model.headline, line: model.line, fault: fault) {
      if let reason = model.reason { Text(reason) }
      if model.isDataDamaged && model.isHosted {
        Text(
          "Only the person whose Xinu Bot this is can bring a copy back, from their own device, to a new installation."
        )
      }
      if model.isPresent && model.goesWithThisMac {
        Label(
          "This folder is on a disk of this Mac and is lost with it.",
          systemImage: "exclamationmark.triangle")
      }
      if model.toPutBack > 0 {
        Text(
          Self.files(
            model.toPutBack, "could not be put back yet. The backup still has it.",
            "could not be put back yet. The backup still has them."))
      }
      if model.gone > 0 {
        Text(
          Self.files(
            model.gone, "is in no backup, so it is lost.",
            "are in no backup, so they are lost.") + " The chat says which.")
      }
      ForEach(model.stale, id: \.name) { set in stale(set) }
      ForEach(model.kept) { aside($0) }
      if showsLosses { LossesView(items: model.losses) }
    } actions: {
      if let main { button(main, .main) }
      if model.gone > 0, main != .letGo, !model.isSecondCopy { button(.letGo, .pale) }
      if main != .folder { button(.folder, .pale) }
      if model.mayTryKey {
        Button("Try My Key…") { model.askForKey() }
          .buttonStyle(WordStyle(colour: model.isDrillDue ? Ink.ink : Ink.text2))
      }
    } rest: {
      if main != .restore, !model.isHosted {
        Button("Restore from a Backup…") { purpose = .restore }.buttonStyle(WordStyle())
      }
      Button(showsLosses ? "Hide the List" : "If This Mac Is Lost") {
        showsLosses.toggle()
        Task { await model.lookAtLosses() }
      }
      .buttonStyle(WordStyle())
    }
    .disabled(model.restore.isReading)
  }

  private enum Act { case again, restore, goOnHere, putBack, folder, letGo }

  /// One black button at a time, for what matters most. It stands first.
  private var main: Act? {
    if model.stillness != nil { return .again }
    if model.isDataDamaged && !model.isHosted { return .restore }
    if model.isSecondCopy { return .goOnHere }
    if model.toPutBack > 0 { return .putBack }
    if model.goesWithThisMac { return .folder }
    return model.gone > 0 ? .letGo : nil
  }

  private func button(_ act: Act, _ kind: PillStyle.Kind) -> some View {
    let title =
      switch act {
      case .again: "Try Again"
      case .restore: "Restore from a Backup…"
      case .goOnHere: "Go On with This Mac"
      case .putBack: model.toPutBack == 1 ? "Put It Back" : "Put Them Back"
      case .folder: "Use Another Folder…"
      case .letGo: "Let \(model.gone == 1 ? "It" : "Them") Go"
      }
    return Button(title) {
      switch act {
      case .again: Task { await model.startAgain() }
      case .restore: purpose = .restore
      case .goOnHere: Task { await model.goOnHere() }
      case .putBack: Task { await model.putBack() }
      case .folder: purpose = .backUp
      case .letGo: Task { await model.letGo() }
      }
    }
    .buttonStyle(PillStyle(kind: kind))
  }

  private static func files(_ n: Int, _ one: String, _ many: String) -> String {
    n == 1 ? "1 damaged file \(one)" : "\(n) damaged files \(many)"
  }

  private func stale(_ set: BackupSet) -> some View {
    let day = BackupModel.day(set.at)
    return HStack(spacing: 20) {
      Text(
        "The backup of \(day) still holds something you deleted\(set.kept ? " after you kept it" : "")."
      )
      Spacer(minLength: 0)
      Button("Keep…") { Task { await model.decide(set, keep: true) } }.buttonStyle(WordStyle())
        .accessibilityLabel("Keep the backup of \(day)")
      Button("Delete…") { Task { await model.decide(set, keep: false) } }
        .buttonStyle(WordStyle(colour: Ink.danger))
        .accessibilityLabel("Delete the backup of \(day)")
    }
  }

  /// Nothing goes from there by itself, and what is purged now stays in it.
  private func aside(_ one: Aside.Kept) -> some View {
    let day = BackupModel.day(one.at.millis)
    return HStack(spacing: 20) {
      Text(
        one.isOfRestore
          ? "What the restore of \(day) had put on this Mac is still here."
          : "What was on this Mac before the restore of \(day) is still here, without its sign-ins, and with all you deleted since."
      )
      Spacer(minLength: 0)
      Button("Delete…") { Task { await model.delete(one) } }
        .buttonStyle(WordStyle(colour: Ink.danger))
        .accessibilityLabel("Delete what was put aside on \(day)")
    }
  }
}

/// What to end from another device, in this order. Names and places, never a value.
struct LossesView: View {
  /// Nil: nobody could be asked.
  let items: [LossItem]?

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("End these from another device, from the top.").font(.headline)
      if let items {
        if items.isEmpty { Text("Nothing yet.").foregroundStyle(Ink.text2) }
      } else {
        Text("Xinu Bot does not answer, so this list cannot be shown now.")
      }
      ForEach(Array((items ?? []).enumerated()), id: \.offset) { _, item in
        VStack(alignment: .leading, spacing: 2) {
          Text(item.name)
          Text(item.where).font(.subheadline).foregroundStyle(Ink.text2)
        }
        .accessibilityElement(children: .combine)
      }
    }
    .textSelection(.enabled)
  }
}
