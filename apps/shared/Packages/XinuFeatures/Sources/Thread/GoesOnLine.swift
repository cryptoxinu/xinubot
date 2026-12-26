import Look
import SwiftUI

/// Where a thread goes on from another one. What stands above it was said there, or it says why nothing does.
struct GoesOnLine: View {
  let earlier: ThreadModel.Earlier
  let again: () -> Void

  var body: some View {
    Group {
      switch earlier {
      case .shown:
        EventLine(Text("New thread from here"), symbol: "arrow.triangle.branch")
      case .coming: EventLine(Text("Getting what was said before…"))
      case .offline: EventLine(Text("What was said before shows when there is a connection."))
      case .gone: EventLine(Text("What was said before is gone. It was removed."))
      case .failed:
        FootLine(Text("What was said before could not be loaded.")) {
          FootButton("Try again", id: "thread.earlier.again", action: again)
        }
        .frame(maxWidth: .infinity)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("thread.earlier")
  }
}
