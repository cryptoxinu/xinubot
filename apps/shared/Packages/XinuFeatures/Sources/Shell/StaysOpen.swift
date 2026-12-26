import SwiftUI
import XinuSync

extension View {
  /// The app does not close itself while this is on screen and `isOn`: a bot that answers, a live picture, a talk by
  /// voice. The owner looks or listens then, and touches nothing.
  func staysOpen(_ workspace: Workspace, while isOn: Bool) -> some View {
    modifier(StaysOpen(workspace: workspace, isOn: isOn))
  }
}

private struct StaysOpen: ViewModifier {
  let workspace: Workspace
  let isOn: Bool
  @State private var id = UUID()

  func body(content: Content) -> some View {
    content
      .onChange(of: isOn, initial: true) { workspace.keepOpen(id, while: isOn) }
      .onDisappear { workspace.keepOpen(id, while: false) }
  }
}
