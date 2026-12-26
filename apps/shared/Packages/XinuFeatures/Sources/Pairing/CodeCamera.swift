import Look
import SwiftUI
import XinuCompat

/// The picture of the camera with the square in which it looks for a code.
struct CodeCamera: View {
  let scanner: CodeScanner
  /// Then the camera says what helps, and there is no code to look for.
  @Binding var isRefused: Bool
  let found: (String) -> Void

  var body: some View {
    ZStack {
      Tint.camera
      scanner.view(found).onPreferenceChange(CameraRefused.self) { isRefused = $0 }
      if !isRefused {
        Viewfinder().accessibilityElement().accessibilityLabel("Camera, looking for the code")
      }
    }
  }
}

/// Where the code is that the camera wants to see.
struct CameraHint: View {
  let title: LocalizedStringKey
  let line: LocalizedStringKey

  var body: some View {
    FirstPlace.hint {
      VStack(spacing: Space.xs) {
        Text(title).font(Letters.heading).foregroundStyle(Tint.onCamera)
          .accessibilityAddTraits(.isHeader)
        Text(line).font(Letters.message).foregroundStyle(Tint.onCameraLine)
      }
      .multilineTextAlignment(.center).overCamera().padding(.horizontal, Space.xl)
      .frame(maxWidth: .infinity)
    }
    .ignoresSafeArea()
    .allowsHitTesting(false)
  }
}
