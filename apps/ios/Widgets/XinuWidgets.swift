import AppIntents
import SwiftUI
import WidgetKit

@main
struct XinuWidgets: WidgetBundle {
  init() {
    // What a control offers to choose from is read here. What it does is done in the app.
    let door = HouseDoor.ofFile()
    AppDependencyManager.shared.add(dependency: door)
  }

  var body: some Widget {
    NeedsYouWidget()
    NextTripWidget()
    KeptViewSmall()
    KeptViewMedium()
    TaskActivityWidget()
    RoomsSmall()
    RoomsMedium()
    PartControl()
    LockControl()
    SceneControl()
  }
}
