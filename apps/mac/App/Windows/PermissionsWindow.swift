import HelperCore
import PermissionGuide
import SwiftUI

/// Walks the owner through what macOS asks for itself. It reads only while it is open.
struct PermissionsWindow: View {
  let model: HostModel
  let guide: GuideModel
  let stop: () -> Void
  @Environment(\.controlActiveState) private var activity

  var body: some View {
    ScrollView {
      GuidePage(
        guide, isStopped: model.isStopped, start: { Task { await model.startAgain() } }, stop: stop)
    }
    .frame(minWidth: 520, minHeight: 480)
    .task { await guide.open() }
    .onDisappear { guide.close() }
    .onChange(of: activity) {
      if activity == .key { Task { await guide.look() } }
    }
  }
}
