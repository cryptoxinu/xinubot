import Foundation
import Look
import SwiftUI
import XinuProtocol

/// Until L84a, the host can miss a secret and the picture stays in the talk. Ask before the outbox
/// can start an upload, including when the owner asks in another thread.
public struct PhotoWarning: Identifiable {
  public let id = UUID()
  let draft: UnsentText
  let about: String?
  let beside: Bool
  let newThread: Bool
}

extension PhotoWarning {
  /// Set for good once the owner has sent a photo after reading it.
  public static let confirmed = "confirmedPhotoWarning"
  public static var words: LocalizedStringKey {
    "Don’t share photos of cards or passwords. Photos stay in the conversation and an AI model may see them."
  }
}

extension ThreadModel {
  func sendMessage(confirming warning: PhotoWarning? = nil, withoutOpening: Bool = false) async
    -> Bool
  {
    guard maySendPhotos(newThread: false, confirming: warning) else { return false }
    return await composer.send(checked: withoutOpening, pin: pin)
  }

  func maySendPhotos(newThread: Bool, confirming warning: PhotoWarning?) -> Bool {
    let key = PhotoWarning.confirmed
    if let warning {
      guard photoWarning?.id == warning.id, warning.newThread == newThread else { return false }
      photoWarning = nil
      // Another window may have changed the message, or a late photo may have arrived.
      guard composer.canSend, composer.typed == warning.draft, composer.about == warning.about,
        composer.isBeside == warning.beside
      else {
        composer.problem = "The message changed. Check it before sending."
        return false
      }
      photoDefaults.set(true, forKey: key)
      return true
    }
    guard photoWarning == nil else { return false }
    guard composer.canSend,
      composer.attachments.contains(where: {
        $0.mediaType.lowercased().hasPrefix("image/") || ShownFile($0).isPicture
      }), !photoDefaults.bool(forKey: key)
    else { return true }
    photoWarning = PhotoWarning(
      draft: composer.typed, about: composer.about, beside: composer.isBeside, newThread: newThread)
    return false
  }
}

struct PhotoWarningSheet: View {
  let newThread: Bool
  let send: () -> Void
  let cancel: () -> Void

  var body: some View {
    AskSheet(alignment: .leading) {
      Text("Check before sending").titleLetters().accessibilityAddTraits(.isHeader)
      Text(PhotoWarning.words).font(Letters.message).fixedSize(horizontal: false, vertical: true)
    } buttons: {
      Pill(
        newThread ? "Send in a new thread" : "Send message", size: .large,
        id: "composer.photo.send", action: send)
      SheetWord("Cancel", id: "composer.photo.cancel", action: cancel)
        .keyboardShortcut(.cancelAction)
    }
  }
}
