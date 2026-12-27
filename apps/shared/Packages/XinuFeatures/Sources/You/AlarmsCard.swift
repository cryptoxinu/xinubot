import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync

/// The reminders that sound as a real alarm on one phone: whether they may, on which phone, and what stands there.
struct AlarmsCard: View {
  let workspace: Workspace
  let stage: Stage
  @State private var answer = Reading<AlarmsAnswer>()

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      if let now = answer.value {
        AlarmsView(now: now, time: workspace.now()) { change($0) }
          .disabled(!workspace.link.isLive)
      }
    }
    .rereads(workspace, stage, on: workspace.news.automations) { await read() }
  }

  private func read() async { await answer.read("/alarms", of: workspace) }

  private func change(_ body: JSONObject) {
    Task {
      do {
        _ = try await workspace.now(Mutation(kind: .other, route: "POST /alarms", body: body))
        await read()
      } catch { stage.problem = Words.problem(error) }
    }
  }
}

/// The card itself, for an answer of the Mac.
struct AlarmsView: View {
  /// More of them would push the other cards off the page.
  private static let most = 6
  let now: AlarmsAnswer
  let time: Date
  let change: (JSONObject) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      CardHead(Text("Real alarms"), line: Text(verbatim: AlarmWords.line(now)))
      if now.on {
        if let trouble = AlarmWords.trouble(now) {
          NoteLine(
            symbol: "exclamationmark.triangle", text: Text(verbatim: trouble), tint: Tint.danger
          )
          .accessibilityIdentifier("alarms.trouble")
        }
        if now.phones.count > 1 {
          ForEach(now.phones, id: \.id) { phone in
            AnswerRow(
              Text(MarkedText.attributed(phone.name)), isPicked: phone.id == now.phone,
              id: "alarms.phone"
            ) { change(["phone": .string(phone.id)]) }
          }
        }
        ForEach(now.kinds, id: \.self) { kind in
          HStack(spacing: Space.m) {
            Text("Always for “\(kind)”").font(Letters.second).foregroundStyle(Tint.ink)
              .frame(maxWidth: .infinity, alignment: .leading)
            WordButton("Stop this", .ink, id: "alarms.kind") {
              change(["kinds": .array(now.kinds.filter { $0 != kind }.map { .string($0) })])
            }
            .frame(minHeight: Size.touch)
          }
        }
        ForEach(now.alarms.prefix(Self.most), id: \.firingId) { one in
          CardHead(
            Text(MarkedText.attributed(one.text)),
            line: Text(
              MarkedText.attributed(
                "\(Words.at(Date(millis: one.at), now: time)). \(one.line)"))
          )
          .accessibilityElement(children: .combine).accessibilityIdentifier("alarms.one")
        }
      }
      if now.on {
        WordButton("Turn real alarms off", .ink, id: "alarms.off") { change(["on": .bool(false)]) }
          .frame(minHeight: Size.touch)
      } else {
        Pill("Allow real alarms", id: "alarms.on") { change(["on": .bool(true)]) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain).accessibilityIdentifier("alarms")
  }
}

/// What the card says. The lines of the single alarms are the Mac's.
enum AlarmWords {
  static func line(_ now: AlarmsAnswer) -> String {
    guard now.on else {
      return "Ask a bot for a real alarm, and one iPhone sounds also when it is silent. "
        + "Until then every reminder is a usual one."
    }
    guard let phone = phone(now) else {
      return "A reminder for which you ask for one sounds also when the iPhone is silent."
    }
    return "A reminder for which you ask for one sounds on \(phone.name), also when it is silent."
  }

  /// Why no alarm comes, whatever was asked for.
  static func trouble(_ now: AlarmsAnswer) -> String? {
    guard let phone = phone(now) else {
      return "No iPhone of yours can set an alarm, so your reminders come as usual ones."
    }
    return switch phone.can {
    case .denied:
      "\(phone.name) does not allow alarms for Xinu Bot, so your reminders come as usual ones. "
        + "You can allow them in the Settings of the iPhone, under Apps, Xinu Bot."
    case .unasked:
      "\(phone.name) has not asked you yet. Open Xinu Bot there and allow alarms. "
        + "Until then your reminders come as usual ones."
    case .unsupported:
      "\(phone.name) cannot set alarms for Xinu Bot, so your reminders come as usual ones."
    case .allowed, .unknown, nil: nil
    }
  }

  private static func phone(_ now: AlarmsAnswer) -> AlarmPhone? {
    now.phones.first { $0.id == now.phone } ?? (now.phones.count == 1 ? now.phones[0] : nil)
  }
}
