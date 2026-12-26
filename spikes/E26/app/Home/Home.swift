import HomeKit
import SwiftUI

@main struct HomeApp: App {
  var body: some Scene { WindowGroup { Home() } }
}

struct Home: View {
  @State private var house = House()
  @State private var second = ""

  var body: some View {
    List {
      Section("Q5  The device in Apple Home too") {
        Button("Add to Apple Home") {
          Task {
            do {
              // Without a code: the system shows its own screen. Is the device of a minute ago offered there?
              let result = try await HMAccessorySetupManager().performAccessorySetup(
                using: HMAccessorySetupRequest())
              second = "Added: \(result.accessoryUniqueIdentifiers.count)"
            } catch {
              let e = error as NSError
              second = "\(e.domain) \(e.code)"
            }
          }
        }
        Text(second)
      }
      Section("Q6  What Apple Home calls them") {
        Button("Ask") { house.ask() }
        Text(house.sum)
        ForEach(house.lines, id: \.self) { Text($0) }
      }
    }
  }
}

/// Reads names and rooms and shows them. It keeps nothing, sends nothing and changes nothing.
@MainActor @Observable final class House: NSObject, HMHomeManagerDelegate {
  private(set) var sum = ""
  private(set) var lines: [String] = []
  private var manager: HMHomeManager?

  /// The system asks its question when the first manager is made.
  func ask() {
    let manager = HMHomeManager()
    manager.delegate = self
    self.manager = manager
  }

  nonisolated func homeManagerDidUpdateHomes(_: HMHomeManager) { Task { @MainActor in show() } }

  nonisolated func homeManager(
    _: HMHomeManager, didUpdate status: HMHomeManagerAuthorizationStatus
  ) { Task { @MainActor in show() } }

  private func show() {
    guard let manager else { return }
    let accessories = manager.homes.flatMap(\.accessories)
    let matter = accessories.filter { $0.matterNodeID != nil }
    lines = accessories.map { "\($0.name), \($0.room?.name ?? "no room")" }
    sum = """
      Allowed: \(manager.authorizationStatus.contains(.authorized)). Homes: \(manager.homes.count). \
      Accessories: \(accessories.count), of these Matter: \(matter.count)
      """
  }
}
