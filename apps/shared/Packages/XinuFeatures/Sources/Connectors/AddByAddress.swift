import Foundation
import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuSync

/// A connector that no list has: the address of its server, or the configuration that its maker gives out. What is
/// typed goes to the Mac, which takes every secret out of it and asks for that by itself.
struct AddByAddress: View {
  let flow: ConnectionFlow
  @State private var words = ""
  @State private var name = ""
  @State private var wantsKey = false
  @State private var folders: [PolicyNow.Folder] = []
  @State private var folder: PolicyNow.Folder?
  @State private var inside = ""

  /// The service of the list that opens this page.
  static let service = "mcp.address"

  var body: some View {
    let given = GivenServer(words)
    AskSheet {
      VaultFace(service: "Add by address")
      HeroWords(
        title: Text("Add by address"),
        line: Text("For a service with an MCP server. You sign what it is before it may start."))
      VStack(alignment: .leading, spacing: Space.ten) {
        box("Address or configuration") {
          TextField(
            "Address or configuration", text: $words,
            prompt: Text(verbatim: "mcp.example.com/mcp").foregroundStyle(Tint.text2),
            axis: .vertical
          )
          .lineLimit(1...8).plainEntry().accessibilityIdentifier("address.words")
        }
        box("Name, if you like") {
          TextField(
            "Name, if you like", text: $name,
            prompt: Text(verbatim: given?.name ?? "").foregroundStyle(Tint.text2)
          )
          .accessibilityIdentifier("address.name")
        }
        switch given?.kind {
        case .address:
          CheckLine(Text("It takes a key instead of a sign-in"), isOn: $wantsKey)
            .font(Letters.second).accessibilityIdentifier("address.key")
        case .local: place
        case .configuration, nil: EmptyView()
        }
      }
      if let missing = flow.missing {
        Say(missing, font: Letters.second, colour: Tint.danger)
          .accessibilityIdentifier("address.missing")
      }
    } buttons: {
      if given?.kind == .local, let folder {
        add(given, to: folder.space, .main)
      } else if let old = flow.changing {
        add(given, to: old.space, .main)
      } else {
        add(given, to: "personal", .main)
        add(given, to: "work", .pale)
      }
    }
    .privacySensitive()
    .onAppear {
      guard let old = flow.changing, words.isEmpty else { return }
      (words, name) = (Self.address(of: old), old.label)
      wantsKey = old.own?.signIn == .key
    }
    .task { folders = await flow.folders() }
  }

  /// Where the old one leads, when the owner knows that: its host, with the path that they had typed.
  static func address(of old: ConnectionView) -> String {
    let typed = old.address ?? ""
    guard let host = old.leadsTo, var parts = URLComponents(string: typed) else { return typed }
    let named = host.split(separator: ":", maxSplits: 1).map(String.init)
    parts.host = named.first
    parts.port = named.count > 1 ? Int(named[1]) : nil
    return parts.string ?? typed
  }

  /// A server on this Mac is copied out of a folder that the owner opened before.
  @ViewBuilder private var place: some View {
    if folders.isEmpty {
      Say(
        "This server runs on your Mac. Put it into a folder that Xinu Bot may read first.",
        font: Letters.second)
    } else {
      WordMenu(id: "address.folder") {
        ForEach(folders) { folder in
          Button("\(folder.label), \(Words.space(folder.space))") { self.folder = folder }
        }
      } words: {
        Text(folder.map { "In \($0.label), \(Words.space($0.space))" } ?? "Choose its folder")
      }
      box("Folder inside it") {
        TextField("Folder inside it", text: $inside).plainEntry()
          .accessibilityIdentifier("address.inside")
      }
    }
  }

  private func box(_ label: LocalizedStringKey, @ViewBuilder field: () -> some View) -> some View {
    VStack(alignment: .leading, spacing: Space.xs) {
      Text(label).font(Letters.small).foregroundStyle(Tint.text2).accessibilityHidden(true)
      field().entryLook()
    }
  }

  private func add(_ given: GivenServer?, to space: Slug, _ kind: PillKind) -> some View {
    BigPill(ConnectionWords.connect(to: space), kind, id: "address.\(space)") {
      guard let given else { return }
      let place = given.kind == .local ? folder.map { ($0.folderId, inside) } : nil
      await flow.add(
        given.definition(wantsKey: wantsKey, in: place), named: name.isEmpty ? nil : name, to: space
      )
    }
    .disabled(given == nil || (given?.kind == .local && folder == nil))
  }
}

/// What was pasted, as far as it has to be understood here: the Mac checks all of it.
struct GivenServer: Equatable {
  enum Kind { case address, configuration, local }

  let kind: Kind
  let name: String
  private let servers: JSONObject

  init?(_ words: String) {
    let words = words.trimmingCharacters(in: .whitespacesAndNewlines)
    if words.contains("{") {
      // Many pages show the inside of the braces only.
      guard let given = Self.object(words) ?? Self.object("{\(words)}") else { return nil }
      let named: JSONObject
      if case .object(let servers)? = given["mcpServers"] {
        named = servers
      } else if given["command"] != nil || given["url"] != nil {
        named = ["connector": .object(given)]
      } else {
        named = given
      }
      guard let first = named.keys.sorted().first, case .object(let server)? = named[first] else {
        return nil
      }
      (kind, name, servers) = (server["command"] == nil ? .configuration : .local, first, named)
    } else {
      let address = words.contains("://") ? words : "https://\(words)"
      guard !words.isEmpty, !words.contains(where: \.isWhitespace),
        let url = URL(string: address), let host = url.host(), host.contains(".")
      else { return nil }
      (kind, name) = (.address, Self.name(of: host))
      servers = [name: .object(["url": .string(address)])]
    }
  }

  func definition(wantsKey: Bool, in folder: (id: FolderId, inside: String)?) -> JSONValue {
    var servers = servers
    if wantsKey, kind == .address, case .object(var server)? = servers[name] {
      server["headerSecretKeys"] = .array([.string("Authorization")])
      servers[name] = .object(server)
    }
    var whole: JSONObject = ["mcpServers": .object(servers)]
    if let folder {
      let inside = folder.inside.trimmingCharacters(in: .whitespaces)
      whole["folder"] = .object([
        "folderId": .string(folder.id), "relPath": .string(inside),
      ])
    }
    return .object(whole)
  }

  private static func object(_ words: String) -> JSONObject? {
    try? JSONDecoder().decode(JSONObject.self, from: Data(words.utf8))
  }

  /// "mcp.example.com" is known as "example".
  private static func name(of host: String) -> String {
    var parts = host.split(separator: ".").map(String.init)
    while parts.count > 2, ["mcp", "api", "www"].contains(parts[0].lowercased()) {
      parts.removeFirst()
    }
    return parts.count > 1 ? parts[parts.count - 2] : host
  }
}
