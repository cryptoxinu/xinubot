import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// What the bots can do with a plug-in, each thing by itself, and what it may touch.
struct PlugInParts: View {
  let one: ExtensionShown
  let model: PlugInsModel
  let connect: () -> Void

  private var skills: [ExtensionSkill] { PlugInWords.skills(one.items) }

  var body: some View {
    let programs = one.items.filter(PlugInWords.runs)
    let runsScripts = programs.contains { if case .script = $0 { true } else { false } }
    if !skills.isEmpty {
      GroupLabel("Your bots can")
      if skills.contains(where: { !$0.description.isEmpty }) {
        Text(verbatim: PlugInWords.makersWords).font(Letters.second).foregroundStyle(Tint.text2)
          .fixedSize(horizontal: false, vertical: true).padding(.horizontal, Space.page)
      }
      ForEach(skills, id: \.id) { skill in
        SkillRow(
          skill: skill, runsScripts: runsScripts,
          // Before the signature, and while its files are not the signed ones, nothing of it can be turned on.
          hasChoice: one.state == .installed,
          canTurn: model.canAct && model.workspace.canApprove
        ) { isOn in Task { await model.turn([skill], on: isOn) } }
      }
    }
    let touches = PlugInWords.touches(one)
    let servers = PlugInWords.servers(one.items)
    if !touches.isEmpty || !servers.isEmpty {
      GroupLabel("What it may touch")
      VStack(alignment: .leading, spacing: Space.ten) {
        ForEach(touches, id: \.self) { Text(verbatim: $0) }
        ForEach(servers, id: \.id) { server in
          VStack(alignment: .leading, spacing: Space.s) {
            Text(MarkedText.attributed(PlugInWords.reaches(server))).exactly()
            WordButton("Connect it", .ink, id: "plug_in.connect.\(server.name)") { connect() }
          }
        }
      }
      .font(Letters.message).foregroundStyle(Tint.ink)
      .fixedSize(horizontal: false, vertical: true)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.top, Space.xs)
      .accessibilityElement(children: .contain).accessibilityIdentifier("plug_in.touches")
    }
    if !programs.isEmpty {
      GroupLabel("In the bot’s own Mac")
      ForEach(programs, id: \.id) { item in
        if case .localServer(let server) = item {
          PlugInServer(
            server: server, plugIn: one.id, isInstalled: one.state == .installed, model: model)
        } else if case .script(let script) = item {
          PartRow(symbol: "terminal", title: script.path, lines: [PlugInWords.program(script)])
        }
      }
    }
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
  let runsScripts: Bool
  let hasChoice: Bool
  let canTurn: Bool
  let turn: (Bool) -> Void

  var body: some View {
    let name = PlugInWords.named(skill.name)
    Abreast(alignment: .firstTextBaseline, spacing: Space.card) {
      words(name).frame(maxWidth: .infinity, alignment: .leading)
      if hasChoice {
        // It says the other word once the owner has signed, and stays as it is until then.
        WordMenu(id: "plug_in.skill.\(skill.name)") {
          choice("On", true)
          choice("Off", false)
        } words: {
          ChoiceWord(skill.enabled ? "On" : "Off")
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(MarkedText.attributed(name)).exactly())
            .accessibilityValue(Text(skill.enabled ? "On" : "Off"))
        }
        .disabled(!canTurn)
      }
    }
    .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    .frame(minHeight: Size.touch)
  }

  @ViewBuilder private func choice(_ title: LocalizedStringKey, _ isOn: Bool) -> some View {
    Button {
      if skill.enabled != isOn { turn(isOn) }
    } label: {
      if skill.enabled == isOn { Label(title, systemImage: "checkmark") } else { Text(title) }
    }
  }

  private func words(_ name: String) -> some View {
    VStack(alignment: .leading, spacing: Space.hair) {
      Text(MarkedText.attributed(name)).exactly().font(Letters.message.medium)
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
    .accessibilityElement(children: .combine)
  }
}

/// Another version that waits: what the bots could do then, and what they no longer could.
struct PlugInUpdateView: View {
  let update: ExtensionUpdate
  let now: ExtensionShown

  var body: some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      GroupLabel("\(PlugInWords.way(update))")
      VStack(alignment: .leading, spacing: Space.xs) {
        ForEach(PlugInWords.changes(update, of: now), id: \.self) { line in
          Text(MarkedText.attributed(line)).exactly().foregroundStyle(Tint.ink)
        }
        Text("All else stays as you have it.").foregroundStyle(Tint.text2)
        Text(MarkedText.attributed(PlugInWords.cameFrom(update.source, update.git))).exactly()
          .foregroundStyle(Tint.text2)
      }
      .font(Letters.message).fixedSize(horizontal: false, vertical: true)
      .padding(.horizontal, Space.page)
    }
    .accessibilityElement(children: .contain).accessibilityIdentifier("plug_in.update")
  }
}
