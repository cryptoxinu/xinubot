import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What "in the morning" and "in the evening" mean for a reminder. The other parts of the day are changed by saying so.
enum DayHour: String, CaseIterable, Identifiable {
  case morning, evening

  var id: String { rawValue }
  var name: LocalizedStringResource {
    switch self {
    case .morning: "In the morning"
    case .evening: "In the evening"
    }
  }
  /// Before the owner has chosen one. `daemon/test/reminders/day-hours.test.ts` holds it to the table that the Mac reads.
  var usual: String {
    switch self {
    case .morning: "08:00"
    case .evening: "19:00"
    }
  }
}

/// What the page needs of the open app.
@MainActor
protocol DayHoursHost: AnyObject, Sendable {
  var link: LinkState { get }
  func dayHours() async throws -> OwnerStateEntry?
  func now(_ mutation: Mutation) async throws -> JSONValue
}

extension Workspace: DayHoursHost {
  func dayHours() async throws -> OwnerStateEntry? { try await store.state(DayHoursModel.key) }
}

@MainActor @Observable
final class DayHoursModel {
  nonisolated static let key = "dayparts"

  /// As the Mac has them.
  private(set) var hours: [DayHour: String] = [:]
  private(set) var problem: String?
  private(set) var isSaving = false
  var chosen: [DayHour: String] = [:]

  @ObservationIgnored let host: any DayHoursHost

  init(host: any DayHoursHost) { self.host = host }

  var changed: [DayHour] {
    DayHour.allCases.filter { part in chosen[part].map { $0 != hour(part) } ?? false }
  }
  var canSave: Bool { host.link.isLive && !isSaving && !changed.isEmpty }

  func hour(_ part: DayHour) -> String { hours[part] ?? part.usual }
  func shown(_ part: DayHour) -> String { chosen[part] ?? hour(part) }

  func load() async {
    guard let entry = try? await host.dayHours() else { return }
    guard case .object(let value) = entry.value, case .object(let times)? = value["times"] else {
      return
    }
    for part in DayHour.allCases {
      if case .string(let time)? = times[part.rawValue] { hours[part] = time }
    }
  }

  /// Each on its own: when the way to the Mac breaks off, what it has taken stays taken and is shown as that.
  func save() async {
    guard canSave else { return }
    (isSaving, problem) = (true, nil)
    defer { isSaving = false }
    for part in changed {
      guard let time = chosen[part] else { continue }
      do {
        let answer = try await host.now(
          Mutation(
            kind: .other, route: "POST /reminders/dayparts",
            body: ["part": .string(part.rawValue), "time": .string(time)])
        ).read(DayPartAnswer.self)
        hours[part] = answer.time
        chosen[part] = nil
      } catch is CancellationError {
        return
      } catch {
        problem = Words.problem(error)
        return
      }
    }
  }

  // MARK: The clock of the picker

  static func date(_ time: String, on day: Date, _ calendar: Calendar = .current) -> Date {
    let parts = time.split(separator: ":").compactMap { Int($0) }
    guard parts.count == 2 else { return day }
    return calendar.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: day) ?? day
  }

  static func time(_ date: Date, _ calendar: Calendar = .current) -> String {
    let parts = calendar.dateComponents([.hour, .minute], from: date)
    return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
  }
}

enum DayHoursSurface: Surface {
  nonisolated static let id = "day_hours"

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any DayHoursHost {
      DayHoursPage(model: DayHoursModel(host: host))
    }
  }
}

struct DayHoursPage: View {
  @State private var model: DayHoursModel

  init(model: DayHoursModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("Your hours", id: "day_hours") {
      VStack(alignment: .leading, spacing: Space.l) {
        Text("When you ask for a reminder in the morning or in the evening, it comes at this time.")
          .font(Letters.second).foregroundStyle(Tint.text2)
        ForEach(DayHour.allCases) { part in
          DatePicker(selection: time(part), displayedComponents: .hourAndMinute) {
            Text(part.name).font(Letters.message).foregroundStyle(Tint.ink)
          }
          .frame(minHeight: Size.touch).accessibilityIdentifier("day_hours.\(part.rawValue)")
        }
        Text("Reminders that are set already stay as they are.")
          .font(Letters.small).foregroundStyle(Tint.text2)
        if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("day_hours.problem")
        } else if !model.host.link.isLive {
          Text("Your Mac cannot be reached. You can change this when it is back.")
            .font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page)
      .disabled(!model.host.link.isLive || model.isSaving)
    } buttons: {
      Pill("Save", size: .large, id: "day_hours.save") { Task { await model.save() } }
        .disabled(!model.canSave)
    }
    .task { await model.load() }
  }

  private func time(_ part: DayHour) -> Binding<Date> {
    Binding {
      DayHoursModel.date(model.shown(part), on: Date())
    } set: {
      model.chosen[part] = DayHoursModel.time($0)
    }
  }
}
