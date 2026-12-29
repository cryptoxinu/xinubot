import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// Finds a service by its name or by another one that the owner may have for it. All of the list is here already, so no
/// word of a search leaves the device (rule 40).
enum ServiceSearch {
  static func find(_ words: String, in services: [ServiceView]) -> [ServiceView] {
    let wanted = words.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !wanted.isEmpty else { return services }
    return services.filter { service in
      ([service.name] + service.aliases).contains { has($0, wanted) }
    }
  }

  /// "taches" finds "Tâches", whatever language the device speaks.
  private static func has(_ name: String, _ wanted: String) -> Bool {
    name.range(
      of: wanted, options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive]) != nil
  }
}

/// What can be added, with a field that searches it.
struct AddServices: View {
  static let field = "connections.search"

  let model: ConnectionsModel
  let open: (ConnectionFlow.Page) -> Void
  let onSearch: () -> Void
  @State private var words = ""
  @FocusState private var isTyping: Bool

  var body: some View {
    let found = model.found(words)
    GroupLabel("Add")
    SearchField(text: $words, isTyping: $isTyping, in: .page, id: Self.field)
      .padding(.horizontal, Space.page).padding(.vertical, Space.s)
      .id(Self.field)
      .onChange(of: words) { onSearch() }
    ForEach(found, id: \.id) { row($0) }
    if found.isEmpty {
      Text("Not in the list").font(Letters.second).foregroundStyle(Tint.text2)
        .padding(.horizontal, Space.page).padding(.vertical, Space.m)
        .accessibilityIdentifier("connections.not_found")
      if let site = model.site { row(site) }
      if let address = model.byAddress { row(address) }
    }
  }

  private func row(_ service: ServiceView) -> some View {
    Button {
      isTyping = false
      open(.service(service.id))
    } label: {
      ListRow(Text(verbatim: service.name).exactly(), line: line(service)) {
        VaultFace(service: service.name)
      } end: {
        if service.available {
          Image(systemName: "plus").font(Letters.tileSymbol).foregroundStyle(Tint.ink)
            .accessibilityHidden(true)
        }
      }
    }
    .buttonStyle(RowStyle())
    .accessibilityHint(service.available ? "Says what it may read" : "Says why it cannot be added")
    .accessibilityIdentifier("service.\(service.id)")
  }

  private func line(_ service: ServiceView) -> Text? {
    let words =
      service.parts.map { ConnectionWords.list($0.map(\.name)) } ?? service.note
      ?? service.can.map { ConnectionWords.things($0.reads) }
    return words.map { Text(verbatim: $0.prefix(1).uppercased() + $0.dropFirst()) }
  }
}

/// A service that lets no program in. The owner reads why, and is not left to look for it elsewhere.
struct ClosedPage: View {
  let flow: ConnectionFlow
  let service: ServiceView

  var body: some View {
    AskSheet {
      VaultFace(service: service.name)
      HeroWords(title: Text(verbatim: service.name).exactly(), line: nil)
      Say(
        service.note ?? ConnectionWords.reason("not_supported", .init(service: service.name)),
        colour: Tint.ink)
    } buttons: {
      BigPill("OK", id: "connection.ok") { flow.close() }
    }
  }
}
