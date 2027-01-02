import SwiftUI

/// What a page does when it is done by itself: back to the one before it. In the window of the Mac a page is no layer
/// of the system, and `dismiss` would close the window.
struct LeavePage {
  fileprivate let desk: Desk?
  fileprivate let dismiss: DismissAction

  @MainActor func callAsFunction() {
    if let desk { desk.back() } else { dismiss() }
  }
}

extension EnvironmentValues {
  var leave: LeavePage { LeavePage(desk: self[Desk.self], dismiss: dismiss) }
}
