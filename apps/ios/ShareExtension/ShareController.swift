import SwiftUI
import UIKit

/// The sheet that the system shows when the owner picks Xinu Bot in the menu of another app.
@objc(ShareController)
final class ShareController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    let session = ShareSession()
    let page = UIHostingController(
      rootView: SharePage(session: session) { [weak self] in
        self?.extensionContext?.completeRequest(returningItems: nil)
      })
    addChild(page)
    page.view.frame = view.bounds
    page.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(page.view)
    page.didMove(toParent: self)
    let things = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    let given = things.flatMap { $0.attachments ?? [] }
    Task { await session.take(given) }
  }
}
