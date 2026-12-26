import Foundation
import UniformTypeIdentifiers

extension NSItemProvider {
  /// Words that lie on the pasteboard or are dragged are words. A text file has a name, or lies on a disk.
  public var isFile: Bool {
    hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
      || !hasItemConformingToTypeIdentifier(UTType.text.identifier)
        && !hasItemConformingToTypeIdentifier(UTType.url.identifier)
      || hasItemConformingToTypeIdentifier(UTType.image.identifier)
        && !hasItemConformingToTypeIdentifier(UTType.text.identifier)
      || suggestedName.map { !($0 as NSString).pathExtension.isEmpty } ?? false
  }
}

#if canImport(UIKit)
  import UIKit

  /// The files and pictures of the pasteboard. Only their types are looked at here, so the system asks the owner
  /// nothing before they paste.
  public enum PastedFiles {
    /// With words beside them the words are what was meant: cells of a table bring a picture of themselves.
    @MainActor static func areThere(_ pasteboard: UIPasteboard) -> Bool { !on(pasteboard).isEmpty }

    @MainActor static func on(_ pasteboard: UIPasteboard) -> [NSItemProvider] {
      pick(pasteboard.itemProviders)
    }

    static func pick(_ all: [NSItemProvider]) -> [NSItemProvider] {
      all.allSatisfy(\.isFile) ? all : []
    }
  }
#else
  import AppKit

  public enum PastedFiles {
    /// Files of the Finder bring their names as text, so they are asked for first. A picture counts when no words lie
    /// beside it.
    static func on(_ pasteboard: NSPasteboard) -> [NSItemProvider] {
      let urls =
        pasteboard.readObjects(
          forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
      if !urls.isEmpty { return urls.compactMap(NSItemProvider.init(contentsOf:)) }
      guard pasteboard.string(forType: .string) == nil else { return [] }
      for type in [UTType.png, .jpeg, .heic, .tiff, .pdf] {
        guard let data = pasteboard.data(forType: .init(type.identifier)) else { continue }
        let provider = NSItemProvider()
        provider.registerDataRepresentation(forTypeIdentifier: type.identifier, visibility: .all) {
          $0(data, nil)
          return nil
        }
        return [provider]
      }
      return []
    }
  }
#endif
