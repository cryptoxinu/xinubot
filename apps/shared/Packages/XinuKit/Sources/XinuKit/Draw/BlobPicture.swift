import Look
import SwiftUI
import XinuProtocol

/// Finds the pictures of a view by their digest. The app gives one that reads its own sealed store.
public struct KitPictures: Sendable {
  let find: @MainActor @Sendable (Sha256) async -> CGImage?
  /// Those that are in memory already, so that nothing flickers and a picture of a view can be made.
  let ready: @MainActor @Sendable (Sha256) -> CGImage?

  public init(
    ready: @escaping @MainActor @Sendable (Sha256) -> CGImage? = { _ in nil },
    find: @escaping @MainActor @Sendable (Sha256) async -> CGImage?
  ) {
    self.ready = ready
    self.find = find
  }
}

extension EnvironmentValues {
  @Entry public var kitPictures = KitPictures { _ in nil }
}

/// A picture that fills its frame, on a quiet ground until it is there.
struct BlobPicture: View {
  let blob: Sha256
  @Environment(\.kitPictures) private var pictures
  @State private var image: CGImage?

  var body: some View {
    Tint.fillSoft.overlay {
      if let shown = image ?? pictures.ready(blob) {
        Image(decorative: shown, scale: 1).resizable().scaledToFill()
      }
    }
    .clipped()
    .task(id: blob) { if pictures.ready(blob) == nil { image = await pictures.find(blob) } }
  }
}
