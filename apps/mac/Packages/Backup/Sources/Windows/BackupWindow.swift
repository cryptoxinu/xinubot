import AppKit
import SwiftUI
import UniformTypeIdentifiers
import XinuProtocol

public struct BackupWindow: View {
  private enum Purpose { case backUp, newKey, restore }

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
      ) { _ in model.forget() }
      .fileImporter(
        isPresented: .init(get: { purpose != nil }, set: { if !$0 { purpose = nil } }),
        allowedContentTypes: [.folder]
      ) { [purpose] result in
        guard let folder = try? result.get() else { return }
        switch purpose {
        case .backUp: Task { await model.choose(folder) }
        case .newKey: Task { await model.choose(folder, isPaperLost: true) }
        case .restore: model.restore.open(folder)
        case nil: break
        }
      }
  }

  @ViewBuilder private var page: some View {
    if model.restore.stage != .none {
      RestoreView(flow: model.restore) { purpose = .restore }
    } else {
      switch model.stage {
      case .checking: Color.clear.frame(height: 1)
      case .start: start
      case .write(let key):
        RecoveryKeyView(key: key, fault: model.fault) { model.wroteItDown() }
      case .typeBack(_, let groups): TypeBackView(model: model, groups: groups)
      case .kept: kept
      case .tryKey: TryKeyView(model: model, key: model.drill) { purpose = .newKey }
      }
    }
  }

  private var start: some View {
    Page(
      title: "Keep a copy off this Mac",
      line: "Every night, sealed with a key that only you have. An external disk is best.",
      fault: model.fault ?? model.restore.fault
    ) {
    } actions: {
      Button("Choose a Folder…") { purpose = .backUp }.buttonStyle(PillStyle())
      if model.mayRestore {
        Button("I Have a Backup…") { purpose = .restore }.buttonStyle(WordStyle())
      }
    }
  }

  private var kept: some View {
    Page(title: model.headline, line: model.line, fault: model.fault) {
      if model.isPresent && model.goesWithThisMac {
        Label(
          "This folder is on a disk of this Mac and is lost with it.",
          systemImage: "exclamationmark.triangle")
      }
      if model.isSecondCopy {
        Text("This one has stopped, so that neither harms the backups of the other.")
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
      if showsLosses { LossesView(items: model.losses) }
    } actions: {
      if model.isSecondCopy {
        Button("Go On with This Mac") { Task { await model.goOnHere() } }.buttonStyle(PillStyle())
      } else if model.toPutBack > 0 {
        Button(model.toPutBack == 1 ? "Put It Back" : "Put Them Back") {
          Task { await model.putBack() }
        }
        .buttonStyle(PillStyle())
      }
      if isFolderTheQuestion { anotherFolder(.main) }
      if model.gone > 0 && !model.isSecondCopy {
        Button("Let \(model.gone == 1 ? "It" : "Them") Go") { Task { await model.letGo() } }
          .buttonStyle(PillStyle(kind: isLossTheQuestion ? .main : .pale))
      }
      if !isFolderTheQuestion { anotherFolder(.pale) }
      if model.mayTryKey {
        Button("Try My Key…") { model.askForKey() }
          .buttonStyle(WordStyle(colour: model.isDrillDue ? Ink.ink : Ink.text2))
      }
      Button(showsLosses ? "Hide the List" : "If This Mac Is Lost") {
        showsLosses.toggle()
        Task { await model.lookAtLosses() }
      }
      .buttonStyle(WordStyle())
    }
  }

  private func anotherFolder(_ kind: PillStyle.Kind) -> some View {
    Button("Use Another Folder…") { purpose = .backUp }.buttonStyle(PillStyle(kind: kind))
  }

  /// One black button at a time, for what matters most. It stands first.
  private var isFolderTheQuestion: Bool {
    model.goesWithThisMac && !model.isSecondCopy && model.toPutBack == 0
  }
  private var isLossTheQuestion: Bool { model.toPutBack == 0 && !isFolderTheQuestion }

  private static func files(_ n: Int, _ one: String, _ many: String) -> String {
    n == 1 ? "1 damaged file \(one)" : "\(n) damaged files \(many)"
  }

  private func stale(_ set: BackupSet) -> some View {
    HStack(spacing: 20) {
      Text("The backup of \(BackupModel.day(set.at)) still holds something you deleted.")
      Spacer(minLength: 0)
      Button("Keep…") { Task { await model.decide(set, keep: true) } }.buttonStyle(WordStyle())
      Button("Delete…") { Task { await model.decide(set, keep: false) } }
        .buttonStyle(WordStyle(colour: Ink.danger))
    }
  }
}

/// What to end from another device, in this order. Names and places, never a value.
struct LossesView: View {
  let items: [LossItem]

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("End these from another device, from the top.").font(.headline)
      if items.isEmpty { Text("Nothing yet.").foregroundStyle(Ink.text2) }
      ForEach(Array(items.enumerated()), id: \.offset) { _, item in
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
