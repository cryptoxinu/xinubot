#if os(iOS)
  import SwiftUI
  import UIKit

  /// The system stops the swipe from the edge together with the bar it hides. This lets it lead back all the same.
  struct SwipeBack: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> Keeper { Keeper() }
    func updateUIViewController(_ keeper: Keeper, context: Context) {}

    final class Keeper: UIViewController, UIGestureRecognizerDelegate {
      override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let swipe = navigationController?.interactivePopGestureRecognizer
        swipe?.delegate = self
        swipe?.isEnabled = true
      }

      /// The first page has nothing behind it, and a second swipe during the first would leave the pages in a knot.
      func gestureRecognizerShouldBegin(_ swipe: UIGestureRecognizer) -> Bool {
        guard let pages = navigationController else { return false }
        return pages.viewControllers.count > 1 && pages.transitionCoordinator == nil
      }
    }
  }
#endif
