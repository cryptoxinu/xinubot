import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuProtocol
import XinuSync

/// What the owner put into the vault from another app (L84a, rule 7): one thing that was shared, or that was dropped on the
/// vault. This device reads it, the Mac sorts it, and no model sees it.
public enum HandedOver {
  public enum Thing: Sendable {
    case words(String)
    case file(PickedFile)
  }

  /// No word could be read, and the file itself cannot be kept.
  public struct NothingRead: Error { public let name: String }

  /// What it is in the vault now. It names no value.
  public struct Kept: Equatable, Sendable { let its: KeptNow }

  public static func keep(
    _ thing: Thing, space: Slug, in desk: VaultDesk
  ) async throws -> Kept {
    switch thing {
    case .words(let words):
      return Kept(its: KeptNow(try await desk.add(VaultGivenScan(text: words, space: space))))
    case .file(let file):
      let text = (try? await words(of: file)) ?? ""
      let original = VaultFiles.isOn ? original(file) : nil
      guard ScanStep.of(text) != .nothing || original != nil else {
        throw NothingRead(name: file.name)
      }
      let scan = VaultGivenScan(text: text, space: space)
      return Kept(its: KeptNow(try await desk.add(scan, original: original)))
    }
  }

  static func original(_ file: PickedFile) -> VaultOriginal {
    VaultOriginal(
      data: file.data, name: file.name,
      type: file.type.preferredMIMEType ?? "application/octet-stream")
  }

  /// The words on a picture or a paper, or those of a text. Of a text that is longer than the Mac takes at once nothing is
  /// taken: a part of it would look like all of it.
  @concurrent nonisolated static func words(of file: PickedFile) async throws -> String {
    if file.type.conforms(to: .image) || file.type.conforms(to: .pdf) {
      return try await PhotoReader.text(in: file.data)
    }
    guard let text = String(data: file.data, encoding: .utf8), !text.contains("\0") else {
      throw PhotoReader.NoPicture()
    }
    return text.utf8.count > PhotoReader.mostText ? "" : text
  }
}

/// Says what went into the vault, once the app is open.
public struct HandedOverSheet: View {
  let kept: [HandedOver.Kept]
  let close: () -> Void

  public init(kept: [HandedOver.Kept], close: @escaping () -> Void) {
    (self.kept, self.close) = (kept, close)
  }

  public var body: some View {
    FittedSheet(id: "shared.kept") {
      HandedOverView(kept: kept)
    } foot: { _ in
      Pill("Done", size: .large, id: "shared.kept.done", action: close).padding(.top, Space.page)
    }
  }
}

struct HandedOverView: View {
  let kept: [HandedOver.Kept]

  var body: some View {
    VStack(alignment: .leading, spacing: Space.l) {
      CardHead(
        Text(verbatim: kept.count == 1 ? "It is in your vault" : "They are in your vault"),
        line: Text(verbatim: "Bots ask you each time until you choose something else."))
      ForEach(Array(kept.enumerated()), id: \.offset) { KeptRow(its: $1.its) }
    }
  }
}
