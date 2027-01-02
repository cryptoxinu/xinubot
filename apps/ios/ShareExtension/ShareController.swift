import SwiftUI
import UIKit
import XinuShared

/// The sheet that the system shows when the owner picks Xinu Bot in the menu of another app.
@objc(ShareController)
final class ShareController: UIViewController {
  private var privacy: SharePrivacy?

  override func viewDidLoad() {
    super.viewDidLoad()
    guard let context = extensionContext else { return }
    let session = ShareSession()
    let toVault: (ShareToVault) -> Void = { [weak self] tap in
      switch tap {
      case .ask: session.askPlace()
      case .back: session.back()
      case .keep(let space):
        guard self?.privacy?.canSave == true else { return }
        session.save(vault: space)
      }
    }
    let page = UIHostingController(
      rootView: SessionPage(
        session: session,
        save: { [weak self] in
          guard self?.privacy?.canSave == true else { return }
          session.save()
        },
        vault: SharesToVault.isOn ? toVault : nil,
        end: { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }))
    let curtain = UIHostingController(rootView: ShareCurtain())
    privacy = SharePrivacy(
      context: context, page: page.view, curtain: curtain.view, canOpen: Self.canOpenProtectedFile)
    for child in [page, curtain] as [UIViewController] {
      addChild(child)
      child.view.frame = view.bounds
      child.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      view.addSubview(child.view)
      child.didMove(toParent: self)
    }
    let things = context.inputItems.compactMap { $0 as? NSExtensionItem }
    let given = things.flatMap { $0.attachments ?? [] }
    Task { await session.take(given) }
  }

  /// The extension may have started after the lock notification. Check a single harmless byte
  /// in its own temporary folder. The share address remains readable after the first unlock.
  private nonisolated static func canOpenProtectedFile() -> Bool {
    let files = FileManager.default
    let file = files.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? files.removeItem(at: file) }
    do {
      let marker = Data([0])
      try marker.write(to: file, options: .completeFileProtection)
      return try Data(contentsOf: file) == marker
    } catch {
      return false
    }
  }
}

/// The page of `XinuShared` on what this session has.
private struct SessionPage: View {
  @Bindable var session: ShareSession
  let save: () -> Void
  let vault: ((ShareToVault) -> Void)?
  let end: () -> Void

  var body: some View {
    SharePage(
      step: session.step, items: session.items, left: session.left, comment: $session.comment,
      save: save, vault: vault,
      close: {
        session.discard()
        end()
      })
  }
}
