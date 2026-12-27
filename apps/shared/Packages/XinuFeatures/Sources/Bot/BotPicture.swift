import Look
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers
import XinuCompat
import XinuProtocol
import XinuSync

enum BotPicture {
  /// Enough for the large face in the maker at the largest text sizes.
  private static let longest = 828

  /// Don't change the draft until the very picture the Mac will keep can be shown.
  @MainActor static func prepare(_ item: PickedItem, in workspace: Workspace) async throws -> Sha256
  {
    let file = try await item.load()
    let jpeg = try await Preparation.botPicture(file.data)
    try Task.checkCancellation()
    let answer = try await workspace.prepareBotPicture(jpeg: jpeg)
    _ = try await image(answer.sha256, in: workspace, size: answer.size)
    return answer.sha256
  }

  @concurrent nonisolated static func image(
    _ digest: Sha256, in workspace: Workspace, size: Int? = nil
  ) async throws -> Image {
    let bytes = try await workspace.botPicture(digest)
    guard size == nil || size == bytes.count, let facts = PictureFacts(bytes),
      facts.type == .jpeg, facts.isDrawn(bytes: bytes.count),
      let image = await Compat.picture(bytes, longest: longest)
    else { throw WorkspaceError.wrongBytes }
    return image
  }
}

/// The same choice while making a bot and while changing its file. A failed replacement leaves the old one.
struct BotPicturePicker: View {
  let workspace: Workspace
  @Binding var picture: Sha256?
  @Binding var preparing: Bool
  let missing: Bool
  @State private var photos = false
  @State private var files = false
  @State private var photo: PhotosPickerItem?
  @State private var picked: Selection?
  @State private var problem: String?

  private struct Selection: Identifiable {
    let id = UUID()
    let item: PickedItem
  }

  var body: some View {
    VStack(spacing: Space.s) {
      Menu {
        Button("Photos", systemImage: "photo") { photos = true }
        Button("Files", systemImage: "paperclip") { files = true }
      } label: {
        PillWords(
          title: Text(picture == nil ? "Choose a picture" : "Change picture"), symbol: "photo"
        )
        .font(Letters.act).foregroundStyle(Tint.ink).frame(minHeight: Size.target)
      }
      .buttonStyle(.plain)
      .accessibilityIdentifier("bot.picture.choose")
      .disabled(!workspace.link.isLive || preparing)
      if preparing {
        note("Preparing the picture…")
      } else {
        if let problem { note(problem) }
        if picture != nil {
          if missing { note("The picture is unavailable. The bot shows its usual face.") }
          WordButton("Remove picture", .ink, id: "bot.picture.remove") {
            problem = nil
            picture = nil
          }
        }
        if !workspace.link.isLive { note("Connect to your Mac to choose a picture.") }
      }
    }
    .photosPicker(
      isPresented: $photos, selection: $photo, matching: .images, preferredItemEncoding: .current
    )
    .onChange(of: photo) { _, item in
      guard let item else { return }
      photo = nil
      choose(PickedItem(item))
    }
    .fileImporter(isPresented: $files, allowedContentTypes: [.image]) { result in
      switch result {
      case .success(let url): choose(PickedItem(url: url))
      case .failure(let error):
        if (error as? CocoaError)?.code != .userCancelled { problem = Self.unreadable }
      }
    }
    .task(id: picked?.id) {
      guard let picked else { return }
      defer {
        self.picked = nil
        preparing = false
      }
      do {
        let digest = try await BotPicture.prepare(picked.item, in: workspace)
        try Task.checkCancellation()
        picture = digest
      } catch is CancellationError {
        return
      } catch WorkspaceError.tooLarge {
        problem = "This picture is too large. Choose a smaller one."
      } catch {
        problem = Self.unreadable
      }
    }
  }

  private static let unreadable = "The picture could not be opened. Try again or choose another."

  private func choose(_ item: PickedItem) {
    problem = nil
    preparing = true
    picked = Selection(item: item)
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
      .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
  }
}
