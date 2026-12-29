import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// What the page needs of the open app.
@MainActor
protocol NoticingHost: AnyObject, Sendable {
  var link: LinkState { get }
  func noticing() async throws -> OwnerStateEntry?
  func now(_ mutation: Mutation) async throws -> JSONValue
}

extension Workspace: NoticingHost {
  func noticing() async throws -> OwnerStateEntry? { try await store.state(NoticingModel.key) }
}

/// Whether the bots look through the mail and the calendars by themselves. It is on until the owner says otherwise.
@MainActor @Observable
final class NoticingModel {
  nonisolated static let key = "noticing"

  private(set) var isOn = true
  private(set) var problem: String?
  private(set) var isSaving = false

  @ObservationIgnored let host: any NoticingHost

  init(host: any NoticingHost) { self.host = host }

  func load() async {
    guard let entry = try? await host.noticing(), case .object(let value) = entry.value,
      case .bool(let on)? = value["on"]
    else { return }
    isOn = on
  }

  /// It stands as the Mac has it: what did not get there is not shown as done.
  func turn(_ on: Bool) async {
    guard host.link.isLive, !isSaving, on != isOn else { return }
    (isSaving, problem) = (true, nil)
    defer { isSaving = false }
    do {
      isOn = try await host.now(
        Mutation(kind: .other, route: "POST /finds/noticing", body: ["on": .bool(on)])
      ).read(NoticingAnswer.self).on
    } catch is CancellationError {
      return
    } catch {
      problem = Words.problem(error)
    }
  }
}

enum NoticingSurface: Surface {
  nonisolated static let id = "noticing"

  @ViewBuilder static func screen(_ parameters: [String: String], _ context: SurfaceContext)
    -> some View
  {
    if let host = context.stage.host as? any NoticingHost {
      NoticingPage(model: NoticingModel(host: host))
    }
  }
}

struct NoticingPage: View {
  @State private var model: NoticingModel

  init(model: NoticingModel) { _model = State(initialValue: model) }

  var body: some View {
    SidePage("What your bots notice", id: "noticing") {
      VStack(alignment: .leading, spacing: Space.l) {
        Toggle(isOn: Binding(get: { model.isOn }, set: { on in Task { await model.turn(on) } })) {
          Text("Notice things for me").font(Letters.message).foregroundStyle(Tint.ink)
        }
        .frame(minHeight: Size.touch).accessibilityIdentifier("noticing.on")
        Text(
          "Your bots look through your mail and calendars for bills, promises, people who wait for you and times that clash. They tell you, and send, pay and delete nothing."
        )
        .font(Letters.second).foregroundStyle(Tint.text2)
        Text("Reminders that you have set still come when this is off.")
          .font(Letters.small).foregroundStyle(Tint.text2)
        if let problem = model.problem {
          Text(verbatim: problem).font(Letters.second).foregroundStyle(Tint.danger)
            .accessibilityIdentifier("noticing.problem")
        } else if !model.host.link.isLive {
          Text("Your Mac cannot be reached. You can change this when it is back.")
            .font(Letters.second).foregroundStyle(Tint.text2)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page)
      .disabled(!model.host.link.isLive || model.isSaving)
    }
    .task { await model.load() }
  }
}
