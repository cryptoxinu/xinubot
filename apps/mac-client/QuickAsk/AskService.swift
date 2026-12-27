import AppKit
import XinuFeatures

/// "Ask Xinu Bot" in the Services menu of every app. It takes the words that are selected and gives nothing back.
@MainActor
final class AskService: NSObject {
  private let ask: @MainActor (QuickArrival) -> Void

  init(ask: @escaping @MainActor (QuickArrival) -> Void) { self.ask = ask }

  /// `NSMessage` in the Info.plist names it.
  @objc func ask(
    _ pasteboard: NSPasteboard, userData: String,
    error: AutoreleasingUnsafeMutablePointer<NSString>
  ) {
    guard let words = pasteboard.string(forType: .string),
      words.contains(where: { !$0.isWhitespace })
    else {
      error.pointee = String(localized: "No words were selected.") as NSString
      return
    }
    ask(.words(words))
  }
}
