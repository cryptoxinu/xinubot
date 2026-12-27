import AppKit
import SwiftUI
import UniformTypeIdentifiers

public struct ExportWindow: View {
  private enum Purpose { case file, place }

  @Bindable private var flow: ExportFlow
  @State private var purpose: Purpose?

  public init(flow: ExportFlow) { self.flow = flow }

  public var body: some View {
    ScrollView { page.padding(32) }
      .scrollBounceBehavior(.basedOnSize)
      .frame(minWidth: 560, minHeight: 340)
      .background(Ink.canvas)
      .background(UnseenWindow())
      .onDisappear { flow.leave() }
      .fileImporter(
        isPresented: .init(get: { purpose != nil }, set: { if !$0 { purpose = nil } }),
        allowedContentTypes: purpose == .place ? [.folder] : [.data]
      ) { [purpose] result in
        guard let url = try? result.get() else { return }
        switch purpose {
        case .file: flow.take(url)
        case .place: flow.open(in: url)
        case nil: break
        }
      }
  }

  @ViewBuilder private var page: some View {
    switch flow.stage {
    case .start:
      Page(
        title: "Open an export",
        line: "It becomes a folder of plain files, which anybody who uses this Mac can read."
      ) {
      } actions: {
        Button("Choose the File…") { purpose = .file }.buttonStyle(PillStyle())
      }
    case .key(let file):
      Page(
        title: "Which key opens it?",
        line: "The key of this export, or the recovery key that you had on paper that day.",
        fault: flow.fault
      ) {
        KeyField(label: "Key", hint: "14 groups of four", text: Bindable(flow.key).typed)
        Text(file.lastPathComponent).font(.subheadline).foregroundStyle(Ink.text2)
          .lineLimit(1).truncationMode(.middle)
      } actions: {
        Button("Choose Where…") { if flow.isKey() { purpose = .place } }
          .buttonStyle(PillStyle())
          .disabled(!flow.key.isComplete)
          .keyboardShortcut(.defaultAction)
        Button("Another File…") { purpose = .file }.buttonStyle(WordStyle())
      }
    case .opening:
      Page(title: "Opening it", line: "A large one takes some minutes.") {
      } actions: {
        Button("Stop") { flow.cancel() }.buttonStyle(WordStyle())
      }
    case .opened(let opened):
      Page(
        title: "It is open",
        line: "\(opened.files.formatted()) files, as it was \(BackupModel.day(opened.at))."
      ) {
        Text(opened.folder.lastPathComponent)
      } actions: {
        Button("Start Reading") {
          NSWorkspace.shared.open(opened.folder.appending(path: "Start Here.html"))
        }
        .buttonStyle(PillStyle())
        Button("Show in Finder") {
          NSWorkspace.shared.activateFileViewerSelecting([opened.folder])
        }
        .buttonStyle(WordStyle())
        Button("Another File…") { purpose = .file }.buttonStyle(WordStyle())
      }
    }
  }
}
