import ImageIO
import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCompat
import XinuProtocol
import XinuSigning
import XinuStore
import XinuSync

/// The Mac names the small copy in a notice, so that is the one they are kept under.
/// The app draws two still poses from the accepted roster, never from the editor or signing sheet.
@MainActor
final class NoticeFaces {
  private var drawn: [Slug: BotFace] = [:]

  static func selection(_ roster: RosterModel) -> [BotFace]? {
    let workspace = roster.workspace
    guard workspace.showsPreviews, workspace.keepsData, workspace.noticePermission == .allowed
    else { return [] }
    guard roster.isLoaded else { return nil }
    return Array(
      (roster.pinned + roster.others).lazy.filter {
        $0.bot.state == .active && $0.face.picture != nil
      }.prefix(Workspace.noticePictureLimit).map(\.face))
  }

  /// Replacing a picture retires the old one before the new one can finish loading.
  func update(_ roster: RosterModel) async {
    guard !Task.isCancelled, let faces = Self.selection(roster) else { return }
    let current = Dictionary(uniqueKeysWithValues: faces.map { ($0.slug, $0) })
    drawn = drawn.filter { current[$0.key] == $0.value }
    let workspace = roster.workspace
    do { try workspace.keepOnlyNoticePictures(current.compactMapValues(\.smallest)) } catch {
      return
    }
    for face in faces where drawn[face.slug] != face {
      guard !Task.isCancelled else { return }
      guard let digest = face.smallest, let image = await Self.cached(digest, in: workspace) else {
        continue
      }
      loaded(image, digest: digest, in: roster)
    }
  }

  /// The ordinary avatar loader can also finish after the roster changed. Check again at the write.
  func loaded(_ image: Image, digest: Sha256, in roster: RosterModel) {
    guard !Task.isCancelled, let faces = Self.selection(roster) else { return }
    for face in faces where face.smallest == digest && drawn[face.slug] != face {
      guard let needs = Self.png(face, image, .needs), let done = Self.png(face, image, .done)
      else { continue }
      do {
        try roster.workspace.keepNoticePicture(
          bot: face.slug, digest: digest, needs: needs, done: done)
        drawn[face.slug] = face
      } catch {
        // A locked device keeps the words alone. Try again the next time the face is shown.
        continue
      }
    }
  }

  /// No request to the Mac, even on a cache miss.
  @concurrent nonisolated static func cached(_ digest: Sha256, in workspace: Workspace) async
    -> Image?
  {
    guard digest.wholeMatch(of: /[a-f0-9]{64}/) != nil, let bytes = workspace.store.file(digest),
      sha256Hex(bytes) == digest, let facts = PictureFacts(bytes), facts.type == .jpeg,
      facts.isDrawn(bytes: bytes.count)
    else { return nil }
    return await Compat.picture(bytes, longest: 114)
  }

  static func png(_ face: BotFace, _ image: Image, _ state: AvatarState) -> Data? {
    let renderer = ImageRenderer(
      content: AvatarFigure(face, state: state, picture: image)
        .frame(width: Size.Avatar.notice, height: Size.Avatar.notice))
    renderer.scale = 2
    let data = NSMutableData()
    guard let drawn = renderer.cgImage,
      let file = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
    else { return nil }
    CGImageDestinationAddImage(file, drawn, nil)
    return CGImageDestinationFinalize(file) ? data as Data : nil
  }
}
