import Foundation
import Look
import SwiftUI
import XinuCompat
import XinuProtocol

/// The script draws. The app owns all fields, links and actions, including the final tap.
struct PageCanvas: View {
  let page: FreeBundle
  let model: KitModel
  let bot: BotFace
  let act: @MainActor @Sendable (KitOutgoing) -> Void
  @Environment(\.scenePhase) private var phase
  @Environment(\.openURL) private var openURL
  @Environment(\.isEnabled) private var isEnabled
  @State private var process = PageProcess()
  @State private var calls = PageCalls()
  @State private var field: PageField?
  @State private var link: PageLink?
  @State private var action: FreeCall?
  @State private var text = ""
  @State private var height = KitSize.oneColumn
  @State private var attempt = 0
  @State private var problem: String?

  private var key: String { ":page:" + page.digest }
  private var state: JSONObject {
    if case .object(let values) = model.state[key] { return values }
    return [:]
  }
  private var blocked: Bool {
    field != nil || link != nil || action != nil || !isEnabled || phase != .active
  }
  var body: some View {
    if FreeRelease.enabled {
      VStack(alignment: .leading, spacing: Space.m) {
        HStack {
          Avatar(bot, size: KitSize.rowMark)
          Text(
            "A free page made by \(bot.name). It cannot reach the internet, your files or your vault."
          ).font(Letters.small)
        }
        if let reason = process.end {
          Text(verbatim: line(reason))
          Button("Start again") {
            process.restart()
            attempt += 1
          }
          if process.loops >= 3 {
            Text(
              "This page has stopped three times. Ask \(bot.name) to repair it in the conversation."
            )
          }
        } else {
          FreeSurface(process).frame(height: height)
            .allowsHitTesting(!blocked).accessibilityHidden(true)
            .overlay { if blocked { Tint.scrim } }
        }
        if let field { editor(field) }
        if let action, let button = model.view.actions?.first(where: { $0.id == action.name }) {
          Text(verbatim: model.view.title).font(Letters.small)
          if let values = action.values, !values.isEmpty, let data = PageCalls.encode(values) {
            Text(verbatim: String(decoding: data, as: UTF8.self)).font(Letters.small)
          }
          Button(button.label) { confirm(action, button) }
          Button("Cancel") { self.action = nil }
        }
        if let problem { Text(verbatim: problem).font(Letters.small) }
        ForEach(page.fields ?? [], id: \.name) { item in
          Button(item.label) { beginField(item) }.disabled(blocked)
        }
        ForEach(page.links ?? [], id: \.name) { item in
          Button(item.label) { link = item }.disabled(blocked)
        }
      }
      .task(id: attempt) {
        guard process.end == nil, let saved = PageCalls.encode(state) else { return }
        await process.begin(
          source: page.files.map(\.text).joined(separator: "\n"), state: saved,
          look: [
            "gap": Double(Space.m), "curve": Double(Corner.tile), "target": Double(Size.target),
          ],
          touched: { calls.closings = 0 }, receive: receive)
      }
      .onChange(of: blocked) { _, value in process.block(value) }
      .onChange(of: phase) { _, value in if value == .background { process.stop(.away) } }
      .onDisappear { process.stop(.away) }
      .sheet(isPresented: Binding(get: { link != nil }, set: { if !$0 { dismissLink() } })) {
        if let link, let url = URL(string: link.url), url.scheme == "https", url.host != nil,
          url.user == nil, url.password == nil
        {
          VStack(alignment: .leading, spacing: Space.m) {
            Text(verbatim: link.label).font(Letters.note)
            Text(verbatim: link.url).textSelection(.enabled).font(Letters.small)
            Button("Open in browser") {
              self.link = nil
              calls.closings = 0
              openURL(url)
            }
            Button("Cancel") { dismissLink() }
          }.padding(Space.page)
        }
      }
    } else {
      Text("The interactive canvas is unavailable here. The page is shown below.").font(
        Letters.small)
    }
  }

  private func dismissLink() {
    if link != nil { calls.closings += 1 }
    link = nil
  }
  private func line(_ why: PageEnd) -> String {
    switch why {
    case .loop: "This page was stopped because it did not answer."
    case .memory: "This page was stopped because memory was short."
    case .away: "This page was stopped while you were away."
    case .unavailable: "This page could not start safely."
    }
  }

  private func beginField(_ item: PageField) {
    text = state[item.name]?.text ?? ""
    field = item
  }
  private func editor(_ item: PageField) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("Typing into a page made by \(bot.name)").font(Letters.small)
      TextField(item.label, text: $text).textContentType(nil).autocorrectionDisabled()
      HStack {
        Button("Done") {
          var values = state
          values[item.name] = .string(text)
          if save(values) {
            field = nil
            calls.closings = 0
            text = ""
          }
        }.disabled(!valid(item))
        Button("Close", systemImage: "xmark") {
          field = nil
          text = ""
          calls.closings += 1
        }
      }
    }
  }

  private func valid(_ item: PageField) -> Bool {
    guard text.count <= (item.max ?? 4096) else { return false }
    switch item.kind {
    case .text: return true
    case .number: return Double(text)?.isFinite == true
    case .date:
      let format = Date.ISO8601FormatStyle().year().month().day()
      return (try? format.parse(text)).map { format.format($0) == text } ?? false
    default: return false
    }
  }

  private func save(_ values: JSONObject) -> Bool {
    guard let data = PageCalls.encode(values) else {
      problem = "This page has too much to save."
      return false
    }
    var next = model.state
    next[key] = .object(values)
    model.move(to: next)
    process.update(data)
    problem = nil
    return true
  }

  private func receive(_ data: Data) {
    guard !blocked, let call = calls.take(data) else { return }
    switch call.op {
    case .get: if let data = PageCalls.encode(state) { process.update(data) }
    case .set: if let values = call.values { _ = save(values) }
    case .size: if let value = call.height { height = CGFloat(value) }
    case .field:
      if let item = page.fields?.first(where: { $0.name == call.name }) { beginField(item) }
    case .link: link = page.links?.first(where: { $0.name == call.name })
    case .act:
      guard model.view.actions?.contains(where: { $0.id == call.name }) == true,
        let values = call.values, Rules.fitting(model.view, values) == values
      else { return }
      action = call
    default: break
    }
  }

  private func confirm(_ call: FreeCall, _ button: Action) {
    guard let values = call.values, Rules.fitting(model.view, values) == values else { return }
    model.move(to: model.state.merging(values) { $1 })
    action = nil
    model.tap(button, row: nil, act)
  }
}
