import Foundation
import Testing
import XinuProtocol
import XinuStore
import XinuSync

@testable import XinuCards
@testable import XinuFeatures

@MainActor @Suite("phone.day_hours") struct DayHoursTests {
  private final class Host: DayHoursHost {
    var link = LinkState.live
    var kept: JSONObject?
    var sent: [Mutation] = []
    var failsAfter: Int?

    func dayHours() async throws -> OwnerStateEntry? {
      kept.map {
        OwnerStateEntry(
          key: "dayparts", rev: 1, stateSeq: 1, deviceId: "dev_1", at: 1,
          value: .object(["times": .object($0)]))
      }
    }

    func now(_ mutation: Mutation) async throws -> JSONValue {
      if let failsAfter, sent.count >= failsAfter { throw TransportError.hostSilent }
      sent.append(mutation)
      return .object(["part": mutation.body["part"]!, "time": mutation.body["time"]!])
    }
  }

  private let host = Host()

  @Test func theUsualHoursStandUntilTheOwnerHasChosen() async {
    let model = DayHoursModel(host: host)
    await model.load()
    #expect(model.hour(.morning) == "08:00" && model.hour(.evening) == "19:00")
    #expect(!model.canSave)
  }

  @Test func onlyWhatChangedIsSent() async {
    host.kept = ["morning": .string("06:30")]
    let model = DayHoursModel(host: host)
    await model.load()
    #expect(model.shown(.morning) == "06:30")
    model.chosen = [.morning: "06:30", .evening: "20:15"]
    await model.save()
    #expect(host.sent.map(\.route) == ["POST /reminders/dayparts"])
    #expect(host.sent.first?.body == ["part": .string("evening"), "time": .string("20:15")])
    #expect(model.hour(.evening) == "20:15" && !model.canSave)
  }

  /// What the Mac has taken is kept, and the other one is still there to be sent again.
  @Test func aBrokenWayLosesNothing() async {
    host.failsAfter = 1
    let model = DayHoursModel(host: host)
    model.chosen = [.morning: "07:00", .evening: "18:00"]
    await model.save()
    #expect(model.hour(.morning) == "07:00" && model.shown(.evening) == "18:00")
    #expect(model.problem != nil && model.canSave)
  }

  @Test func nothingIsSentWithoutAWay() async {
    host.link = .noInternet
    let model = DayHoursModel(host: host)
    model.chosen = [.morning: "07:00"]
    await model.save()
    #expect(host.sent.isEmpty && model.shown(.morning) == "07:00")
  }

  @Test func theClockOfThePickerKeepsTheHour() {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let date = DayHoursModel.date("06:05", on: Date(timeIntervalSince1970: 0), calendar)
    #expect(DayHoursModel.time(date, calendar) == "06:05")
  }
}
