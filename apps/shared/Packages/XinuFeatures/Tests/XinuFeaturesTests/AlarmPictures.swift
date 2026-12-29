import Foundation
import Look
import SwiftUI
import Testing
import XinuProtocol
import XinuSync

@testable import XinuFeatures

/// The card of the real alarms beside the pictures of it in `Pictures`.
@MainActor @Suite struct AlarmPictures {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  /// The Mac grows by its own factor, which its window tests draw.
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  private func expectAlike(_ name: String, _ size: DynamicTypeSize, _ answer: AlarmsAnswer) {
    let problems = LookPicture.check(
      AlarmsView(now: answer, time: Self.now) { _ in }.padding(.vertical, Space.l),
      "alarms-\(name)-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }

  @Test(arguments: Self.sizes) func whileTheyAreOff(size: DynamicTypeSize) {
    expectAlike("off", size, AlarmsAnswer(on: false, phones: [], kinds: [], alarms: []))
  }

  @Test(arguments: Self.sizes) func onOneOfTwoPhones(size: DynamicTypeSize) {
    expectAlike("on", size, .demo(at: Self.now.millis))
  }

  @Test(arguments: Self.sizes) func whereThePhoneAllowsNone(size: DynamicTypeSize) {
    var answer = AlarmsAnswer.demo(at: Self.now.millis)
    answer.phones = [AlarmPhone(id: "dev_red", name: "Red phone", can: .denied)]
    answer.kinds = []
    answer.alarms = Array(answer.alarms.prefix(1))
    answer.alarms[0].state = .refused
    answer.alarms[0].line =
      "“Red phone” does not let Xinu Bot set alarms, so it comes as a usual reminder."
    expectAlike("refused", size, answer)
  }
}
