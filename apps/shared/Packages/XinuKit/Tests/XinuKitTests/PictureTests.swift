import Look
import SwiftUI
import Testing

@testable import XinuKit

/// A few whole views beside the picture that was looked at. Everything else is measured by `ComposeTests`.
@MainActor @Suite struct PictureTests {
  private func check(
    _ number: Int, _ spot: Spot, _ width: CGFloat, size: DynamicTypeSize = .large,
    name: String
  ) {
    let drawn = Drawn.id(number).drawn(spot).background(Tint.canvas)
    for problem in LookPicture.check(drawn, name, width: width, size: size) {
      Issue.record("\(problem)")
    }
  }

  @Test func aCardWithAChart() {
    check(1, .card, 334, name: "card-chart")
  }

  @Test func aPageWithAMonthAndControls() {
    check(3, .page, Size.target == Size.touch ? 353 : 940, name: "page-month")
  }

  @Test func aTableInTheLargestLettersIsRows() {
    check(8, .page, Size.target == Size.touch ? 353 : 520, size: .accessibility2, name: "large")
  }

  @Test func aCardWithAMap() { check(4, .card, 334, name: "card-map") }

  @Test func aPageWithARoom() {
    check(5, .page, Size.target == Size.touch ? 353 : 940, name: "page-room")
  }

  @Test func aPageWithLanes() {
    check(6, .page, Size.target == Size.touch ? 353 : 940, name: "page-lanes")
  }

  @Test func aCardWithATimer() { check(7, .card, 334, name: "card-timer") }

  @Test(.enabled(if: Size.target == Size.pointer, "a phone has no panel; runs on GitHub's Mac"))
  func aPanelWithATable() {
    check(13, .panel, 600, name: "panel-table")
  }
}
