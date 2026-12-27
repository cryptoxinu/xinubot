import Look
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import XinuCompat

/// The plus of the composer: every way to add something to a message.
struct AddMenu: View {
  let composer: ComposerState
  /// Opens the field for something secret, where there is one.
  var lock: (() -> Void)?
  @Environment(\.attachmentSources) private var sources
  @State private var picksPhotos = false
  @State private var picksFiles = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var page: OpenPage?

  private struct OpenPage: Identifiable {
    let id: String
    let page: AttachmentSources.Page
  }

  var body: some View {
    Menu {
      if let camera = sources.camera {
        Button("Camera", systemImage: "camera") { page = OpenPage(id: "camera", page: camera) }
      }
      Button("Photos", systemImage: "photo") {
        guard let stand = sources.photos else {
          picksPhotos = true
          return
        }
        Task { await composer.take(stand()) }
      }
      if let scanner = sources.scanner {
        Button("Scan a paper", systemImage: "doc.viewfinder") {
          page = OpenPage(id: "scanner", page: scanner)
        }
      }
      Button("Files", systemImage: "paperclip") { picksFiles = true }
      if let lock, composer.takesSecrets {
        Divider()
        Button("Something secret", systemImage: "lock", action: lock)
          .disabled(!composer.workspace.link.isLive)
      }
    } label: {
      RoundLabel("Add", "plus")
    }
    .buttonStyle(.plain)
    .disabled(composer.room == 0)
    .accessibilityIdentifier("composer.add")
    // What was filmed goes as a file, which no bot can watch yet.
    .photosPicker(
      isPresented: $picksPhotos, selection: $photos, maxSelectionCount: max(1, composer.room),
      selectionBehavior: .ordered, matching: .any(of: [.images, .videos]),
      preferredItemEncoding: .current
    )
    .fileImporter(
      isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
    ) { result in
      if case .success(let urls) = result { take(urls.map(PickedItem.init(url:))) }
    }
    .onChange(of: photos) { _, picked in
      guard !picked.isEmpty else { return }
      photos = []
      take(picked.map(PickedItem.init))
    }
    .cover(item: $page) { open in
      open.page.view { items in
        page = nil
        take(items)
      }
    }
  }

  private func take(_ items: [PickedItem]) {
    guard !items.isEmpty else { return }
    Task { await composer.take(items) }
  }
}
