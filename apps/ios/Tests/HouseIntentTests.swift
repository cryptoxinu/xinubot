import Foundation
import Testing
import XinuProtocol
import XinuShared
import XinuSync

@testable import XinuPhone

/// What the tiles, the controls and Siri do at home, and what is said of it.
@Suite struct HouseIntentTests {
  /// A lamp and a scene act on a locked phone, and all of it is done in the app: the widgets have no key.
  @Test func theIntentsOfTheHouseRunInTheAppAndADoorAsksForAnUnlockedPhone() {
    #expect(SetPartIntent.authenticationPolicy == .alwaysAllowed)
    #expect(LockPartIntent.authenticationPolicy == .requiresAuthentication)
    #expect(RunSceneIntent.authenticationPolicy == .alwaysAllowed)
    #expect(SetPartIntent.allowedExecutionTargets == .main)
    #expect(LockPartIntent.allowedExecutionTargets == .main)
    #expect(RunSceneIntent.allowedExecutionTargets == .main)
  }

  @Test func onlyWhatAThingHasSaidIsCalledDone() {
    let house = ShownHouse(
      parts: [
        .init(id: "a", name: "Big lamp", symbol: "lightbulb", act: .switches),
        .init(id: "b", name: "Front door", symbol: "lock", act: .locks),
      ], scenes: [.init(id: "c", name: "Evening")])
    func said(_ end: OutsideEnd, _ ask: HouseWish) -> HouseSaid {
      HouseSaid(end, of: ask, in: house)
    }
    #expect(said(.done, .power("a", on: false)).words == "Big lamp is off.")
    #expect(said(.done, .lock("b")).words == "Front door is locked.")
    #expect(said(.done, .scene("c")).words == "Evening is set.")
    #expect(said(.underWay, .lock("b")).words == "Front door was asked to lock.")
    #expect(said(.noWay, .lock("b")).words == "No way to the server.")
    #expect(said(.noWord, .lock("b")).words == "Not known whether it was done.")
    #expect(said(.silent(["Big lamp"]), .scene("c")).words == "Big lamp did not answer.")
    #expect(said(.needsApp, .power("a", on: true)).end == .needsApp)
    #expect(HouseWish.lock("b").part == "b" && HouseWish.scene("c").part == nil)
    let ends: [OutsideEnd] = [
      .silent(["Big lamp"]), .isGone, .noWay, .noWord, .refused(nil), .unpaired,
    ]
    for end in ends { #expect(said(end, .scene("c")).end == .failed) }
  }
}
