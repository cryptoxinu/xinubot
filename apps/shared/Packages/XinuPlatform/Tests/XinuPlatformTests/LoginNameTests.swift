#if os(iOS)
  import SwiftUI
  import Testing
  import UIKit

  @testable import XinuCompat

  @MainActor struct LoginNameTests {
    private func field(in view: UIView) -> UITextField? {
      view as? UITextField ?? view.subviews.lazy.compactMap { field(in: $0) }.first
    }

    /// Whoever types it reads it. A recording of the screen, or another screen that shows this one, has dots.
    @Test func aRecordingHasNoName() async throws {
      let host = UIHostingController(
        rootView: LoginNameField(
          text: .constant("canary-robin"), prompt: Text("Email"), label: Text("Email")))
      let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 300))
      window.rootViewController = host
      window.isHidden = false
      window.layoutIfNeeded()
      let first = try #require(field(in: window))
      #expect(!first.isSecureTextEntry)

      for (state, isDotted) in [(UISceneCaptureState.active, true), (.inactive, false)] {
        window.traitOverrides.sceneCaptureState = state
        for _ in 0..<100 where field(in: window)?.isSecureTextEntry != isDotted {
          window.layoutIfNeeded()
          await Task.yield()
        }
        let now = try #require(field(in: window))
        #expect(now.isSecureTextEntry == isDotted)
        #expect(now.text == "canary-robin")
      }
    }
  }
#endif
