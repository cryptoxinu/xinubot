import Testing

@testable import HelperCore

@Suite("setup") struct SetupTests {
  private func finding(_ check: String, _ state: PostureFinding.State) -> PostureFinding {
    PostureFinding(check: check, state: state, critical: true, sentence: "\(check) needs you.")
  }
  private var good: HealthInputs {
    var inputs = HealthInputs()
    inputs.posture = ["own_account", "home_folder", "admins", "group_write", "browser"]
      .map { finding($0, .ok) }
    inputs.address.route = .published("mac.example.net")
    return inputs
  }

  @Test func aFinishedSetupHasNothingLeft() {
    let steps = setupSteps(good, startsAtLogin: true)
    #expect(steps.count == 7)
    #expect(steps.allSatisfy { $0.isDone })
  }

  @Test func eachConditionThatIsNotMetSaysWhatToDo() {
    for check in ["own_account", "home_folder", "admins", "group_write", "browser"] {
      for state in [PostureFinding.State.fault, .unknown] {
        var inputs = good
        inputs.posture = inputs.posture.map { $0.check == check ? finding(check, state) : $0 }
        let left = setupSteps(inputs, startsAtLogin: true).filter { !$0.isDone }
        #expect(left.map(\.id) == [check])
        #expect(left.first?.sentence == "\(check) needs you.")
      }
    }
    #expect(setupSteps(good, startsAtLogin: false).filter { !$0.isDone }.map(\.id) == ["login"])
    var inputs = good
    inputs.address.route = .notPublished
    let left = setupSteps(inputs, startsAtLogin: true).filter { !$0.isDone }
    #expect(left.map(\.id) == ["address"])
    #expect(left.first?.sentence.contains("serve --bg") == true)
  }

  @Test func whatWasNotLookedAtIsNotDone() {
    #expect(setupSteps(HealthInputs(), startsAtLogin: true).filter(\.isDone).map(\.id) == ["login"])
  }
}
