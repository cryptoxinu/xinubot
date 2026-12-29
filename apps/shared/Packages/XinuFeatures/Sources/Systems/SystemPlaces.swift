import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// What the search over all bots finds of the systems, on the phone.
struct FoundSystems: View {
  let found: SystemsFound
  let go: (Place) -> Void

  var body: some View {
    if found.hasList {
      row(SystemWords.title, SystemWords.card, SystemsSurface.route(), id: "found.systems")
    }
    ForEach(found.systems, id: \.place) { system in
      row(
        MarkedText.legible(system.name), SystemWords.state(system), SystemSurface.route(system),
        id: "found.system.\(system.slug)")
    }
  }

  private func row(
    _ title: String, _ line: String, _ route: SurfaceRoute, id: String
  ) -> some View {
    Button {
      go(.surface(route))
    } label: {
      ListRow(Text(verbatim: title), line: Text(verbatim: line)) { Tile(SystemWords.symbol) }
    }
    .buttonStyle(RowStyle()).accessibilityElement(children: .combine)
    .accessibilityIdentifier(id)
  }
}

/// The same in the sidebar of the Mac, where a row bears the face of the bot that built it.
struct FoundSideSystems: View {
  let found: SystemsFound
  let roster: RosterModel
  let desk: Desk

  var body: some View {
    if found.hasList {
      row(.app, SystemWords.title, SystemWords.card, SystemsSurface.route(), id: "found.systems")
    }
    ForEach(found.systems, id: \.place) { system in
      row(
        roster.entry(system.bot)?.face ?? .app, MarkedText.legible(system.name),
        SystemWords.state(system), SystemSurface.route(system), id: "found.system.\(system.slug)")
    }
  }

  private func row(
    _ face: BotFace, _ title: String, _ line: String, _ route: SurfaceRoute, id: String
  ) -> some View {
    let isOpen = desk.spot == .page(.surface(route))
    return Button {
      desk.go(to: .surface(route))
    } label: {
      SideRow(face, title: title, state: .idle, line: line, rank: .plain, time: nil)
    }
    .buttonStyle(HoverStyle(.row, isOpen: isOpen))
    .padding(.horizontal, Space.s)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(isOpen ? .isSelected : [])
    .accessibilityIdentifier(id)
  }
}
