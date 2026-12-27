import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// The tools of a connector: what each does in the words of its maker, and what the owner lets bots do with it. What is
/// chosen here counts once it is signed on the next sheet, where all of it is read in full.
struct ToolsPage: View {
  @Bindable var flow: ConnectionFlow

  var body: some View {
    if let choices = Binding($flow.tools) {
      AskSheet {
        VaultFace(service: flow.name)
        HeroWords(
          title: Text(verbatim: "Tools of \(flow.name)").exactly(),
          line: Text(verbatim: line(choices.wrappedValue)))
        if flow.row?.checkedLongAgo == true {
          Say(ConnectionWords.checkedLongAgo, colour: Tint.ink)
        }
        if choices.wrappedValue.hasNew { Say(ConnectorWords.guessed, colour: Tint.ink) }
        if choices.wrappedValue.tools.count > 2 {
          WordMenu(id: "tools.all") {
            Button("As your rules say") { choices.wrappedValue.setAll(nil) }
            Button("Ask each time") { choices.wrappedValue.setAll(.asks) }
            Button("Off") { choices.wrappedValue.setAll(.off) }
          } words: {
            Text("Set all of them")
          }
        }
        let names = ConnectorWords.names(choices.wrappedValue.tools.map(\.name))
        VStack(spacing: 0) {
          ForEach(choices.tools) { tool in
            ToolRow(
              tool: tool, title: names[tool.wrappedValue.name] ?? tool.wrappedValue.name,
              isOpen: choices.wrappedValue.waiting.count == 1 && tool.wrappedValue.waits
            )
          }
        }
      } buttons: {
        BigPill("Go on", id: "tools.sign") { await flow.signTools() }
          .disabled(!choices.wrappedValue.canGoOn)
        WordButton("Cancel", id: "tools.not_now") { flow.close() }
      }
    }
  }

  private func line(_ choices: ToolChoices) -> String {
    let waiting = choices.waiting.count
    if waiting == 0 { return "What you change here counts once you have signed it." }
    if waiting == choices.tools.count { return "They stay off until you allow them." }
    return waiting == 1
      ? "One is new or changed. It stays off until you allow it."
      : "\(waiting) are new or changed. They stay off until you allow them."
  }
}

private struct ToolRow: View {
  @Binding var tool: ToolChoices.Tool
  /// Its name as people write it.
  let title: String
  @State var isOpen: Bool
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Hairline()
      Button {
        withAnimation(Motion.unless(reduceMotion, Motion.settle)) { isOpen.toggle() }
      } label: {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          VStack(alignment: .leading, spacing: 0) {
            Text(MarkedText.attributed(title)).exactly().font(Letters.message.medium)
              .foregroundStyle(Tint.ink)
            Text(verbatim: state).font(Letters.second).foregroundStyle(Tint.text2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: isOpen ? "chevron.up" : "chevron.down").font(Letters.chevron)
            .foregroundStyle(Tint.text2).accessibilityHidden(true)
        }
        .multilineTextAlignment(.leading).frame(minHeight: Size.touch)
      }
      .buttonStyle(RowStyle())
      .accessibilityValue(isOpen ? Text("Open") : Text("Closed"))
      .accessibilityIdentifier("tool.\(tool.name)")
      if isOpen { details.padding(.bottom, Space.m) }
    }
  }

  private var state: String {
    let word =
      switch tool.rule.setting {
      case .off: "Off"
      case .asks: "Asks each time"
      case .free, nil: tool.rule.onlyReads ? "On, it only reads" : "As your rules say"
      }
    guard tool.waits else { return word }
    return tool.before == nil ? "New · \(word)" : "Changed · \(word)"
  }

  private var details: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      ToolWords(rule: tool.rule, old: tool.oldDescription, lines: tool.lines)
      ThreePills(
        ["As your rules say", "Ask each time", "Off"], picked: picked,
        id: "tool.setting.\(tool.name)"
      ) { tool.rule.setting = [nil, .asks, .off][$0] }
      CheckLine(Text("It only reads"), isOn: $tool.rule.onlyReads)
        .accessibilityIdentifier("tool.reads.\(tool.name)")
      CheckLine(Text("Its answers are private"), isOn: $tool.rule.readsPrivate)
        .accessibilityIdentifier("tool.private.\(tool.name)")
      TechnicalDetails(id: "tool.technical.\(tool.name)") {
        SignedFact("Its exact name", tool.name)
        if let takes = ToolLines(tool.lines).technical { SignedFact(ConnectorWords.fact(takes)) }
        Text("What a bot finds it by").font(Letters.small).foregroundStyle(Tint.text2)
          .accessibilityHidden(true)
        TextField("What a bot finds it by", text: $tool.rule.line).entryLook()
          .accessibilityIdentifier("tool.line.\(tool.name)")
      }
    }
    .font(Letters.second).foregroundStyle(Tint.ink)
  }

  private var picked: Int {
    switch tool.rule.setting {
    case .free, nil: 0
    case .asks: 1
    case .off: 2
    }
  }
}
