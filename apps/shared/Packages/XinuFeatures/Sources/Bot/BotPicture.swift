import Look
import Observation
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
  @MainActor static func prepare(
    _ item: PickedItem, in workspace: Workspace, show: (Avatar.Preview) -> Void = { _ in }
  ) async throws -> Sha256 {
    let file = try await item.load()
    let jpeg = try await Preparation.botPicture(file.data)
    try Task.checkCancellation()
    let answer = try await workspace.prepareBotPicture(jpeg: jpeg)
    let verified = try await image(answer.sha256, in: workspace, size: answer.size)
    try Task.checkCancellation()
    show((answer.sha256, verified))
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

/// The page owns the preview so it stays visible when the picker goes away.
@MainActor @Observable
final class BotPictureChoice {
  private struct Selection {
    let id = UUID()
    let item: PickedItem
  }

  private(set) var preview: Avatar.Preview?
  /// The one that the owner put away last, for the way back.
  private(set) var before: Sha256?
  private var picked: Selection?
  var selection: UUID? { picked?.id }
  var preparing: Bool { picked != nil }

  func choose(_ item: PickedItem) { picked = Selection(item: item) }

  func prepare(in workspace: Workspace, set: (Sha256) -> Void) async throws {
    guard let picked else { return }
    defer { if selection == picked.id { self.picked = nil } }
    _ = try await BotPicture.prepare(picked.item, in: workspace) { verified in
      guard selection == picked.id else { return }
      (preview, before) = (verified, nil)
      set(verified.digest)
    }
  }

  /// From the picture that stands to the drawn face, and from there back to it.
  func swap(_ standing: Sha256?) -> Sha256? {
    let next = standing == nil ? before : nil
    before = standing
    return next
  }
}

/// The face of a bot, tapped like the photo of a contact: take one, choose one, or drop one on it. Beside it stands the
/// other face that it can have, one tap away. A picture that fails leaves the one that is there.
struct BotPicturePicker: View {
  let workspace: Workspace
  let face: BotFace
  var state = AvatarState.idle
  let size: CGFloat
  @Binding var picture: Sha256?
  let choice: BotPictureChoice
  @Environment(\.attachmentSources) private var sources
  @State private var missing = false
  @State private var photos = false
  @State private var files = false
  @State private var photo: PhotosPickerItem?
  @State private var page: AttachmentSources.OpenPage?
  @State private var isUnderDrop = false
  @State private var problem: String?

  var body: some View {
    VStack(spacing: Space.s) {
      Avatar(
        face, state: isUnderDrop ? .heard : state, size: size, pictureMissing: $missing,
        preview: choice.preview
      )
      .overlay(alignment: .bottomTrailing) { if canChoose || choice.preparing { mark } }
      .overlay { if canChoose { menu } }
      .overlay(alignment: .bottomLeading) { if canChoose { other } }
      if let problem {
        note(problem)
      } else if missing, picture != nil, choice.preview?.digest != picture {
        note("The picture is unavailable. The bot shows its usual face.")
      }
    }
    .onDrop(of: [.image], isTargeted: $isUnderDrop) { dropped in
      guard canChoose, let first = dropped.first else { return false }
      choose(PickedItem(first))
      return true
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
    .cover(item: $page) { open in
      open.page.view { items in
        page = nil
        if let first = items.first { choose(first) }
      }
    }
    .task(id: choice.selection) {
      do {
        try await choice.prepare(in: workspace) { picture = $0 }
      } catch is CancellationError {
        return
      } catch WorkspaceError.tooLarge {
        problem = "This picture is too large. Choose a smaller one."
      } catch {
        problem = Self.unreadable
      }
    }
  }

  private var canChoose: Bool { workspace.link.isLive && !choice.preparing }

  /// It lies over the face and is not around it, so that the face goes on moving while the menu is open.
  private var menu: some View {
    Menu {
      if let camera = sources.camera {
        Button("Camera", systemImage: "camera") { page = .init(id: "camera", page: camera) }
      }
      Button("Photos", systemImage: "photo") {
        guard let stand = sources.photos else {
          photos = true
          return
        }
        Task { if let first = await stand().first { choose(first) } }
      }
      Button("Files", systemImage: "paperclip") { files = true }
    } label: {
      Circle().fill(.clear).contentShape(.circle)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text(picture == nil ? "Choose a picture" : "Change the picture"))
    .accessibilityIdentifier("bot.picture.choose")
  }

  private var mark: some View {
    Group {
      if choice.preparing {
        ProgressView().controlSize(.small).accessibilityLabel("Preparing the picture")
      } else {
        Image(systemName: "camera.fill").font(Letters.caption).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
      }
    }
    .dynamicTypeSize(...DynamicTypeSize.xxLarge)
    .frame(width: Size.Avatar.header, height: Size.Avatar.header)
    .background(Tint.raised, in: .circle)
    .overlay { Circle().stroke(Tint.hairline) }
    .allowsHitTesting(false)
  }

  /// The drawn face while a picture stands. After that the picture, until the page is left.
  @ViewBuilder private var other: some View {
    if picture != nil || choice.before != nil {
      Button {
        problem = nil
        picture = choice.swap(picture)
      } label: {
        Avatar(
          face.with(picture: picture == nil ? choice.before : nil), size: Size.Avatar.inline,
          preview: choice.preview
        )
        .dynamicTypeSize(.large)
        .frame(width: Size.Avatar.header, height: Size.Avatar.header)
        .background(Tint.raised, in: .circle)
        .overlay { Circle().stroke(Tint.hairline) }
        .frame(width: Size.target, height: Size.target, alignment: .bottomLeading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(Text(picture == nil ? "Back to the picture" : "Back to the drawn face"))
      .accessibilityIdentifier("bot.picture.other")
    }
  }

  private static let unreadable = "The picture could not be opened. Try again or choose another."

  private func choose(_ item: PickedItem) {
    problem = nil
    choice.choose(item)
  }

  private func note(_ words: String) -> some View {
    Text(verbatim: words).font(Letters.small).foregroundStyle(Tint.text2)
      .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
  }
}
