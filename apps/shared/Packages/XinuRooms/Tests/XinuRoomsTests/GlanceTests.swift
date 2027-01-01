import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol

@testable import XinuRooms

/// The house on a widget: which things stand there, and that it says nothing of a door.
@MainActor @Suite struct GlanceTests {
  private func parts(_ change: (inout HouseView) -> Void = { _ in }) -> [GlancePart] {
    var house = SampleHouse.design()
    house.change(change)
    return HouseGlance.parts(of: house.view, time: evening)
  }

  @Test func whatTheOwnerUsesMostComesFirst() {
    let house = SampleHouse.design()
    let used = [house.id("Desk lamp"), house.id("Coffee machine")]
    let names = parts { $0.often = used }.map(\.name)
    #expect(Array(names.prefix(2)) == ["Desk lamp", "Coffee machine"])
    #expect(names.count == house.view.parts.count && Set(names).count == names.count)
  }

  /// A finger that slips must not switch what is to be left alone.
  @Test func whatIsLeftAloneIsNotAmongTheFirst() throws {
    let all = parts { $0.often = [SampleHouse.design().id("Fish tank")] }
    let tank = try #require(all.firstIndex { $0.name == "Fish tank" })
    #expect(tank >= 8)
  }

  @Test func aDoorIsNamedAndNothingIsSaidOfIt() throws {
    for name in ["Front door", "Garage door"] {
      let door = try #require(parts().first { $0.name == name })
      #expect(door.line == "Look in Rooms" && !door.isOn && door.look == .off)
      #expect(door.act == (name == "Front door" ? .locks : .none))
    }
    #expect(parts().first { $0.name == "Heating" }?.act == GlancePart.Act.none)
  }

  // MARK: Pictures

  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private struct Item: Identifiable {
    let part: GlancePart
    var id: PartId { part.id }
  }

  /// The place that the system gives to the two sizes of a widget on a phone, without its margins.
  @Test(arguments: Self.sizes) func widgets(size: DynamicTypeSize) {
    let items = parts().map(Item.init)
    let sheet = VStack(alignment: .leading, spacing: Space.xl) {
      grid(items, across: 1, down: 4).frame(width: 126, height: 126)
      grid(items, across: 2, down: 4).frame(width: 306, height: 126)
      grid(items, across: 2, down: 3).frame(width: 306, height: 106)
    }
    // As `WidgetFace` has it: the square does not grow with the letters.
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    let largest = size == .large ? "" : "-largest"
    let problems = LookPicture.check(
      sheet.padding(Space.l), "widgets" + largest, width: 393, size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  private func grid(_ items: [Item], across: Int, down: Int) -> some View {
    GlanceGrid(items, across: across, down: down) {
      GlanceTile($0.part.name, line: $0.part.line, symbol: $0.part.symbol, look: $0.part.look)
    }
  }
}
