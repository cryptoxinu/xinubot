import ActivityKit
import AlarmKit
import AppIntents
import Foundation
import SwiftUI
import UserNotifications
import XinuPlatform

/// The alarms of this phone, which sound also in silent mode and through a Focus.
final class PhoneAlarms: AlarmSetter {
  let records: any AlarmRecords
  private let answer: @Sendable (NoticeReply) async -> Void

  /// `answer`: hands on what the owner said with a button, as a notice does.
  init(records: any AlarmRecords, answer: @escaping @Sendable (NoticeReply) async -> Void) {
    self.records = records
    self.answer = answer
  }

  func permission() -> AlarmPermission { Self.word(AlarmManager.shared.authorizationState) }

  func ask() async -> AlarmPermission {
    (try? await AlarmManager.shared.requestAuthorization()).map(Self.word) ?? permission()
  }

  private static func word(_ state: AlarmManager.AuthorizationState) -> AlarmPermission {
    switch state {
    case .authorized: .allowed
    case .denied: .denied
    case .notDetermined: .unasked
    @unknown default: .denied
    }
  }

  func standing() -> Set<UUID>? { AlarmList.standing() }

  func set(_ alarm: RealAlarm) async throws(AlarmRefusal) {
    do {
      _ = try await AlarmManager.shared.schedule(id: alarm.id, configuration: Self.make(alarm))
    } catch AlarmManager.AlarmError.maximumLimitReached { throw .limit } catch { throw .failed }
  }

  func cancel(_ id: UUID) {
    // It throws for one that is not there any more, and that is what was asked for.
    try? AlarmManager.shared.cancel(id: id)
  }

  /// A second button of the app's own: the countdown of the system would need a widget, which this app does not have.
  static func make(_ alarm: RealAlarm) -> AlarmManager.AlarmConfiguration<ReminderAlarm> {
    let alert = AlarmPresentation.Alert(
      title: "\(alarm.title)",
      secondaryButton: AlarmButton(
        text: "In 10 minutes", textColor: .white, systemImageName: "clock.arrow.circlepath"),
      secondaryButtonBehavior: .custom)
    return .alarm(
      schedule: .fixed(alarm.at),
      attributes: AlarmAttributes(
        presentation: AlarmPresentation(alert: alert), metadata: ReminderAlarm(), tintColor: .gray),
      stopIntent: StopAlarm(alarm.id), secondaryIntent: PutOffAlarm(alarm.id))
  }

  /// The owner has heard it: it is noted first, and then the notice behind it goes.
  func heard(_ id: UUID) throws -> AlarmRecord? {
    let one = try records.change { book -> AlarmRecord? in
      guard let one = book.alarms.values.first(where: { $0.alarm == id }) else { return nil }
      book.alarms[one.firing]?.state = .stopped
      return one
    }
    if let one {
      UNUserNotificationCenter.current().removePendingNotificationRequests(
        withIdentifiers: [one.net])
    }
    return one
  }

  /// As a notice that is put off: it comes again also when the Mac cannot be reached.
  func putOff(_ id: UUID) async throws {
    guard let one = try heard(id) else { return }
    await answer(
      NoticeReply(notice: one.notice, category: "reminder", action: "soon", url: one.url))
  }
}

/// The words of a reminder are not in here, as the system keeps this for the app.
struct ReminderAlarm: AlarmMetadata {}

/// The button that ends the sound. It says that the owner has heard it, and not that it is done.
struct StopAlarm: LiveActivityIntent {
  static let title: LocalizedStringResource = "Stop the alarm"
  static let isDiscoverable = false
  @Parameter(title: "Alarm") var alarm: String
  @Dependency private var alarms: PhoneAlarms

  init() {}
  init(_ id: UUID) { alarm = id.uuidString }

  func perform() async throws -> some IntentResult {
    if let id = UUID(uuidString: alarm) {
      try? AlarmManager.shared.stop(id: id)
      _ = try alarms.heard(id)
    }
    return .result()
  }
}

struct PutOffAlarm: LiveActivityIntent {
  static let title: LocalizedStringResource = "Put the alarm off"
  static let isDiscoverable = false
  @Parameter(title: "Alarm") var alarm: String
  @Dependency private var alarms: PhoneAlarms

  init() {}
  init(_ id: UUID) { alarm = id.uuidString }

  func perform() async throws -> some IntentResult {
    if let id = UUID(uuidString: alarm) {
      try? AlarmManager.shared.stop(id: id)
      try await alarms.putOff(id)
    }
    return .result()
  }
}
