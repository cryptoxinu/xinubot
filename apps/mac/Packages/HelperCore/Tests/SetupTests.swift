import Testing
import XinuProtocol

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
    inputs.daemon = .running
    inputs.permissions = Switches.namespaces.map {
      HelperNamespace(name: $0, switchOn: false, permission: .notAsked)
    }
    return inputs
  }

  @Test func aFinishedSetupHasNothingLeft() {
    let steps = setupSteps(good, startsAtLogin: true)
    #expect(steps.count == 9)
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

  /// Only what the owner switched on is missing, and Health says the same.
  @Test func aPermissionThatMacOSTookAwayIsNamed() {
    var inputs = good
    inputs.permissions = [
      .init(name: "apple.calendar", switchOn: true, permission: .missing),
      .init(name: "apple.contacts", switchOn: true, permission: .ok),
      .init(name: "apple.messages", switchOn: false, permission: .missing),
    ]
    let left = setupSteps(inputs, startsAtLogin: true).filter { !$0.isDone }
    #expect(left.map(\.id) == ["permissions"] && left.first?.sentence == "Still missing: Calendar.")
    #expect(healthRows(inputs).filter { $0.isPermission && $0.weight == .fault }.count == 1)
  }

  @Test func whatWasNotLookedAtIsNotDone() {
    #expect(setupSteps(HealthInputs(), startsAtLogin: true).filter(\.isDone).map(\.id) == ["login"])
  }

  @Test func aServiceThatDoesNotServeIsNeverAllSet() {
    #expect(setupHeadline(setupSteps(good, startsAtLogin: true)) == "All Set")
    #expect(setupHeadline(nil) == "Checking…")
    for daemon in [
      DaemonCondition.starting, .restoring, .silent, .retrying, .stopping, .stopped,
      .stopIncomplete,
      .down("It failed."),
    ] {
      var inputs = good
      inputs.daemon = daemon
      let steps = setupSteps(inputs, startsAtLogin: true)
      #expect(steps.filter { !$0.isDone }.map(\.id) == ["running"])
      #expect(steps.last?.sentence.isEmpty == false)
      #expect(setupHeadline(steps) == "1 Left")
    }
  }

  @Test func aNameTheOwnerTypedIsSavedAndNotVerified() {
    var inputs = good
    inputs.address.route = .entered("mac.example.net")
    let steps = setupSteps(inputs, startsAtLogin: true)
    let address = steps.first { $0.id == "address" }
    #expect(address?.state == .unverified)
    #expect(address?.sentence.contains("Name saved, connection unverified") == true)
    #expect(setupHeadline(steps).contains("Unverified"))
  }

  @Test func anAddressThatChangedStillAsksForTheRestart() {
    var inputs = good
    inputs.startedWith = inputs.address
    inputs.address.route = .published("other.example.net")
    let step = setupSteps(inputs, startsAtLogin: true).first { $0.id == "address" }
    #expect(step?.state == .open)
    #expect(step?.sentence.isEmpty == false)
  }
}
