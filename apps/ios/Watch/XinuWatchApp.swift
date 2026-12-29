import SwiftUI
import WatchKit
import XinuWrist

/// The owner's bots on the wrist (W51). It holds no key and has no way to the Mac: all of it goes through the iPhone, and
/// what needs the owner's yes is done there.
@main
struct XinuWatchApp: App {
  @WKApplicationDelegateAdaptor(WatchDelegate.self) private var watch

  var body: some Scene {
    WindowGroup { WristPages(model: watch.model) }
    WKNotificationScene(controller: ApprovalLook.self, category: "approval")
  }
}

/// Lives from the start of the app, also when the system only woke it with something of the iPhone.
@MainActor
final class WatchDelegate: NSObject, WKApplicationDelegate {
  let model: WristModel
  private let link = WatchLink()

  override init() {
    model = WristModel(link: link, shelf: WatchShelf.standard, watch: WristCheck())
    super.init()
    link.tells = { [model] in model.take($0) }
    link.opened = { [model] in Task { await model.connected() } }
  }

  func applicationDidFinishLaunching() { link.open() }
}
