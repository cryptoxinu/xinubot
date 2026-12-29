import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// Each thing that a plug-in brings. A skill has a switch of its own, and what cannot be on says why in its place.
struct PlugInParts: View {
  let one: ExtensionShown
  let model: PlugInsModel
  let connect: () -> Void

  private var skills: [ExtensionSkill] { PlugInWords.skills(one.items) }
  private var others: [ExtensionItem] {
    one.items.filter { if case .skill = $0 { false } else { !PlugInWords.runs($0) } }
  }
  /// What the bot’s own Mac runs.
  private var programs: [ExtensionItem] { one.items.filter(PlugInWords.runs) }
  private var runsScripts: Bool {
    programs.contains { if case .script = $0 { true } else { false } }
  }
  /// Before the signature, and while its files are not the signed ones, nothing of it can be turned on.
  private var hasSwitches: Bool { one.state == .installed }

  var body: some View {
    if !skills.isEmpty {
      GroupLabel("Your bots can")
      ForEach(skills, id: \.id) { skill in
        SkillRow(
          skill: skill, hasSwitch: hasSwitches, runsScripts: runsScripts,
          canTurn: model.canAct && model.workspace.canApprove
        ) { isOn in Task { await model.turn([skill], on: isOn) } }
      }
      let off = skills.filter { !$0.enabled }
      if hasSwitches, off.count > 1 {
        WordButton(id: "plug_in.all") {
          Task { await model.turn(off, on: true) }
        } words: {
          Text(
            off.count > PlugInsModel.atOnce
              ? "Turn on the first \(PlugInsModel.atOnce)" : "Turn on all \(off.count)")
        }
        .disabled(!model.canAct || !model.workspace.canApprove)
        .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
      }
    }
    if !programs.isEmpty {
      GroupLabel("In the bot’s own Mac")
      ForEach(programs, id: \.id) { item in
        if case .localServer(let server) = item {
          PlugInServer(server: server, plugIn: one.id, isInstalled: hasSwitches, model: model)
        } else {
          OtherRow(item: item, connect: connect)
        }
      }
    }
    if !others.isEmpty {
      GroupLabel("Stays off")
      ForEach(others, id: \.id) { OtherRow(item: $0, connect: connect) }
    }
    if let variables = one.variables, !variables.isEmpty {
      GroupLabel("Would ask you for")
      ForEach(Array(variables.enumerated()), id: \.offset) { _, variable in
        row("character.cursor.ibeam", variable.name, [variable.text])
      }
    }
    // Hooks stand first, as the daemon lists them.
    folded(
      "Never runs", "plug_in.never", one.unsupported.map { ($0.path, PlugInWords.never($0.kind)) })
    folded("Left out", "plug_in.skipped", one.skipped.map { ($0.path, $0.reason) })
  }

  @ViewBuilder private func folded(
    _ title: LocalizedStringKey, _ id: String, _ all: [(String, String)]
  ) -> some View {
    if !all.isEmpty {
      GroupLabel(title, note: "\(all.count)")
      Folded(id: id, count: all.count) {
        ForEach(Array(all.enumerated()), id: \.offset) { _, one in row("doc", one.0, [one.1]) }
      }
    }
  }

  private func row(_ symbol: String, _ title: String, _ lines: [String]) -> some View {
    PartRow(symbol: symbol, title: title, lines: lines)
  }
}

/// Words of somebody else, each letter as it is.
struct PartRow: View {
  let symbol: String
  let title: String
  let lines: [String]

  var body: some View {
    TileRow(
      symbol, title: Text(MarkedText.attributed(title)).exactly(),
      line: Text(MarkedText.attributed(lines.filter { !$0.isEmpty }.joined(separator: "\n")))
        .exactly()
    )
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
  }
}

private struct SkillRow: View {
  let skill: ExtensionSkill
  let hasSwitch: Bool
  let runsScripts: Bool
  let canTurn: Bool
  let turn: (Bool) -> Void

  var body: some View {
    Group {
      if hasSwitch {
        // It moves once the owner has signed, and stays where it is until then.
        Toggle(isOn: Binding(get: { skill.enabled }, set: turn)) { words }
          .disabled(!canTurn)
      } else {
        words
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .frame(minHeight: Size.touch)
    .accessibilityIdentifier("plug_in.skill.\(skill.name)")
  }

  private var words: some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(MarkedText.attributed(skill.name)).exactly().font(Letters.message.medium)
        .foregroundStyle(Tint.ink)
      if !skill.description.isEmpty {
        Text(MarkedText.attributed(skill.description)).exactly().font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
      ForEach(PlugInWords.notes(skill, runsScripts: runsScripts), id: \.self) { note in
        Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.ink)
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

private struct OtherRow: View {
  let item: ExtensionItem
  let connect: () -> Void

  var body: some View {
    switch item {
    case .script(let script):
      PartRow(symbol: "terminal", title: script.path, lines: [PlugInWords.program(script)])
    case .localServer(let server):
      PartRow(
        symbol: "terminal", title: server.name,
        lines: PlugInWords.wants(server) + [PlugInWords.off(server)])
    case .remoteServer(let server):
      VStack(alignment: .leading, spacing: 0) {
        PartRow(symbol: "network", title: server.name, lines: PlugInWords.wants(server))
        WordButton("Add it under Connections", id: "plug_in.connect.\(server.name)") { connect() }
          .padding(.horizontal, Space.page)
      }
    case .skill: EmptyView()
    case .unknown(let kind, _):
      PartRow(symbol: "questionmark", title: kind, lines: ["A newer version of this app knows it."])
    }
  }
}

/// A long list behind one tap. A short one stands open.
struct Folded<Rows: View>: View {
  let id: String
  let count: Int
  @ViewBuilder let rows: Rows
  @State private var isOpen = false
  private static var few: Int { 3 }

  var body: some View {
    if count <= Self.few || isOpen { rows }
    if count > Self.few {
      QuietAction(to: Text(isOpen ? "Hide them" : "Show them"), id: id) { isOpen.toggle() }
        .frame(minHeight: Size.touch).padding(.horizontal, Space.page)
    }
  }
}

/// Another version that waits: what it brings, what it changes and what it takes away.
struct PlugInUpdateView: View {
  let update: ExtensionUpdate
  let now: ExtensionShown

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      GroupLabel("\(PlugInWords.way(update))")
      VStack(alignment: .leading, spacing: Space.xs) {
        let changes = PlugInWords.changes(update, of: now)
        ForEach(changes, id: \.self) { line in
          Text(MarkedText.attributed(line)).exactly().foregroundStyle(Tint.ink)
        }
        Text("All else stays as you have it.").foregroundStyle(Tint.text2)
        if let git = update.git {
          Text(MarkedText.attributed("From \(PlugInWords.from(update.source, git))")).exactly()
            .foregroundStyle(Tint.text2)
        }
        Text(verbatim: PlugInWords.files(update)).foregroundStyle(Tint.text2)
      }
      .font(Letters.second).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
      if let all = update.differences, !all.isEmpty {
        Folded(id: "plug_in.differences", count: all.count) {
          ForEach(Array(all.enumerated()), id: \.offset) { _, one in
            PartRow(symbol: "doc", title: one.path, lines: [PlugInWords.what(one.what)])
          }
          if let more = update.moreDifferences {
            Text("And \(more) more, which stand in the text that you sign.").font(Letters.small)
              .foregroundStyle(Tint.text2).padding(.horizontal, Space.page)
          }
        }
      }
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("plug_in.update")
  }
}
