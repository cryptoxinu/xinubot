import AppKit
import HelperCore
import PermissionGuide
import SwiftUI
import XinuProtocol

/// Walks the owner through what macOS asks for itself. It reads only while it is open.
struct PermissionsWindow: View {
  let model: HostModel
  let guide: GuideModel
  let stop: () -> Void
  @State private var folders: [FolderInfo] = []
  @Environment(\.controlActiveState) private var activity

  var body: some View {
    ScrollView {
      GuidePage(
        guide, isStopped: model.isStopped, start: { Task { await model.startAgain() } }, stop: stop)
      VStack(alignment: .leading) {
        Text("Folders on this Mac").font(.headline)
        Text("Choose a folder here, then share it with a space in Xinu Bot under Permissions.")
          .foregroundStyle(.secondary)
        ForEach(folders, id: \.folderId) { folder in
          HStack {
            Text(verbatim: folder.path).textSelection(.enabled)
            Spacer()
            Text(folder.access == .write ? "Read and change" : "Read only")
            Button("Stop sharing") {
              do {
                try model.core.service.chosenFolders.remove(folder.folderId)
                folders = model.core.service.chosenFolders.choices
              } catch { model.fault = "This folder is still shared. Try again." }
            }
          }
        }
        Menu("Choose a folder…") {
          Button("Read only") { choose(changing: false) }
          Button("Read and change") { choose(changing: true) }
        }
      }.padding()
    }
    .frame(minWidth: 520, minHeight: 480)
    .task {
      folders = model.core.service.chosenFolders.choices
      await guide.open()
    }
    .onDisappear { guide.close() }
    .onChange(of: activity) {
      if activity == .key { Task { await guide.look() } }
    }
  }

  private func choose(changing: Bool) {
    let panel = NSOpenPanel()
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    panel.resolvesAliases = false
    guard panel.runModal() == .OK, let url = panel.url else { return }
    Task {
      do {
        let access = changing ? "read and change" : "read"
        guard
          try await OwnerWindow.authenticate(
            "Let Xinu Bot \(access) files in \(url.lastPathComponent).")
        else { return }
        try model.core.service.chosenFolders.choose(url, changing: changing)
        folders = model.core.service.chosenFolders.choices
        await guide.look()
      } catch { model.fault = "Choose the folder itself on this Mac." }
    }
  }
}
