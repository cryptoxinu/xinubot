import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// Where a plug-in came from and every file and program in it, for whoever knows what they are. What of it matters to
/// everybody stands above in plain words.
struct PlugInDetails: View {
  let one: ExtensionShown

  var body: some View {
    Facts {
      SignedFact("Came from", PlugInWords.from(one.source, one.git))
      if let version = one.version { SignedFact("Version", version) }
      if let author = one.author { SignedFact("Says it is by", author) }
      if let license = one.license { SignedFact("License", license) }
      if let homepage = one.homepage { SignedFact("Its page", homepage) }
      if let git = one.git { SignedFact("Commit", git.commit) }
      if let subdir = one.git?.subdir { SignedFact("Folder in it", subdir) }
      if let files = one.files { SignedFact("Files", "\(files)") }
      SignedFact("Its name here", one.id)
      SignedFact("Its digest", one.digest)
    }
    if let update = one.update { changes(update) }
    let programs = one.items.compactMap(Self.program)
    listed("Programs and connections", "plug_in.programs", programs)
    listed(
      "Would ask you for", "plug_in.variables",
      (one.variables ?? []).map { ($0.name, [$0.text]) })
    // Hooks stand first, as the daemon lists them.
    listed(
      "Never runs", "plug_in.never", one.unsupported.map { ($0.path, [PlugInWords.never($0.kind)]) }
    )
    listed("Left out", "plug_in.skipped", one.skipped.map { ($0.path, [$0.reason]) })
  }

  @ViewBuilder private func changes(_ update: ExtensionUpdate) -> some View {
    SheetHeading(PlugInWords.way(update))
    Facts {
      SignedFact("Comes from", PlugInWords.from(update.source, update.git))
      if let git = update.git { SignedFact("Commit", git.commit) }
      SignedFact("Its digest", update.digest)
      SignedFact("Files", PlugInWords.files(update))
    }
    if let all = update.differences, !all.isEmpty {
      Folded(id: "plug_in.differences", count: all.count) {
        rows(all.map { ($0.path, [PlugInWords.what($0.what)]) })
        if let more = update.moreDifferences {
          Text("And \(more) more, which stand in the text that you sign.").font(Letters.small)
            .foregroundStyle(Tint.text2)
        }
      }
    }
  }

  @ViewBuilder private func listed(
    _ title: String, _ id: String, _ all: [(String, [String])]
  ) -> some View {
    if !all.isEmpty {
      SheetHeading(title)
      Folded(id: id, count: all.count) { rows(all) }
    }
  }

  private func rows(_ all: [(String, [String])]) -> some View {
    ForEach(Array(all.enumerated()), id: \.offset) { _, one in
      VStack(alignment: .leading, spacing: Space.hair) {
        Text(MarkedText.attributed(one.0)).exactly().foregroundStyle(Tint.ink)
        ForEach(one.1.filter { !$0.isEmpty }, id: \.self) { line in
          Text(MarkedText.attributed(line)).exactly().foregroundStyle(Tint.text2)
        }
      }
      .font(Letters.second).fixedSize(horizontal: false, vertical: true)
      .padding(.vertical, Space.xs)
      .accessibilityElement(children: .combine)
    }
  }

  private static func program(_ item: ExtensionItem) -> (String, [String])? {
    switch item {
    case .script(let script): (script.path, [PlugInWords.program(script)])
    case .localServer(let server):
      (
        server.name,
        PlugInWords.runs(item)
          ? PlugInWords.there(server) : PlugInWords.wants(server) + [PlugInWords.off(server)]
      )
    case .remoteServer(let server): (server.name, PlugInWords.wants(server))
    case .unknown(let kind, _): (kind, ["A newer version of this app knows it."])
    case .skill: nil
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
        .frame(minHeight: Size.touch)
    }
  }
}
