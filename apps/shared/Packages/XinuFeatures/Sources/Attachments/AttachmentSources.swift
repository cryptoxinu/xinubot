import SwiftUI
import XinuCompat

/// The ways to add something that only the app itself can offer. What it does not have is not in the menu.
public struct AttachmentSources: Sendable {
  /// A page that takes over the screen, and hands over what it made. Nothing when the owner closed it.
  public struct Page: Sendable {
    let view: @MainActor @Sendable (@escaping @MainActor ([PickedItem]) -> Void) -> AnyView

    public init<Content: View>(
      @ViewBuilder _ view:
        @escaping @MainActor @Sendable (@escaping @MainActor ([PickedItem]) -> Void) -> Content
    ) {
      self.view = { AnyView(view($0)) }
    }
  }

  /// The one that is open now.
  struct OpenPage: Identifiable {
    let id: String
    let page: Page
  }

  public var camera: Page?
  public var scanner: Page?
  /// Stands in for the photo picker, which runs outside the app where no test reaches it.
  public var photos: (@MainActor @Sendable () async -> [PickedItem])?

  public init(
    camera: Page? = nil, scanner: Page? = nil,
    photos: (@MainActor @Sendable () async -> [PickedItem])? = nil
  ) {
    self.camera = camera
    self.scanner = scanner
    self.photos = photos
  }
}

extension EnvironmentValues {
  @Entry public var attachmentSources = AttachmentSources()
}
