import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuStore
import XinuSync

/// A program of a plug-in that gives the bots tools. It runs in the bot’s own Mac and is a connection as any other: it is
/// asked for here, and its key, the signature and its tools are on the page of that connection.
struct PlugInServer: View {
  let server: ExtensionLocalServer
  let plugIn: String
  /// Before the signature of the plug-in, and while its files are not the signed ones, there is nothing to add.
  let isInstalled: Bool
  let model: PlugInsModel

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      PartRow(symbol: "terminal", title: server.name, lines: PlugInWords.there(server))
      if isInstalled {
        acts.disabled(!model.canAct).padding(.horizontal, Space.page)
      }
    }
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("plug_in.server.\(server.name)")
  }

  @ViewBuilder private var acts: some View {
    if let added = server.added {
      ActRow {
        WordButton("Open its connection", id: "plug_in.open.\(server.name)") {
          Task { await model.show(added) }
        }
        if added.older {
          WordButton("Add the new ones", .ink, id: "plug_in.renew.\(server.name)") {
            Task { await model.add(server, of: plugIn, to: added.space, reaching: added.hosts) }
          }
        }
        if !added.refused.isEmpty { reach(added) }
      }
    } else {
      WordMenu(id: "plug_in.add.\(server.name)") {
        ForEach(["personal", "work"], id: \.self) { space in
          Button(PlugInWords.adds(to: space)) {
            Task { await model.add(server, of: plugIn, to: space) }
          }
        }
      } words: {
        ChoiceWord("Add its tools")
      }
    }
  }

  /// One at a time, as a program may ask for places that its work does not need.
  private func reach(_ added: ExtensionServerAdded) -> some View {
    WordMenu(id: "plug_in.reach.\(server.name)") {
      ForEach(added.refused, id: \.self) { host in
        Button {
          Task {
            await model.add(server, of: plugIn, to: added.space, reaching: added.hosts + [host])
          }
        } label: {
          Text(MarkedText.attributed(host)).exactly()
        }
      }
    } words: {
      ChoiceWord("Let it reach more")
    }
  }
}

extension PlugInsModel {
  /// The Mac reads what it starts from the files that the owner has signed. Of the app it takes only which one is meant,
  /// and where on the web it may go beside what the plug-in names.
  func add(
    _ server: ExtensionLocalServer, of plugIn: String, to space: Slug, reaching hosts: [String] = []
  ) async {
    await attempt {
      do {
        let made = try await self.workspace.now(
          Mutation(
            kind: .other, route: "POST /accounts",
            body: [
              "service": .string(AddByAddress.service), "space": .string(space),
              "definition": .object([
                "plugIn": .object(["id": .string(plugIn), "server": .string(server.name)]),
                "hosts": .array(hosts.map(JSONValue.string)),
              ]),
            ]), reading: AccountAnswer.self)
        guard let row = made.accounts.first else { throw DaemonError.unreadable }
        await self.open(ConnectionsSurface.repairing(row.id))
      } catch DaemonError.refused(let body)
        where [.invalidArgument, .notFound, .unsupported, .tooLarge].contains(body.code)
      {
        self.problem =
          body.code == .tooLarge ? body.message : "Your Mac did not take this: \(body.message)."
      }
    }
  }

  func show(_ added: ExtensionServerAdded) async { await open(["account": added.accountId]) }

  private func open(_ connection: [String: String]) async {
    await stage.perform(.open(surface: ConnectionsSurface.id, connection), card: nil)
  }
}

extension PlugInWords {
  /// Whether the bot’s own Mac can start it. An older daemon has no such Mac and says that nothing is built.
  static func runs(_ item: ExtensionItem) -> Bool {
    switch item {
    case .script(let script): script.unsupported == nil
    case .localServer(let server): server.unsupported == nil && server.cannot == nil
    case .skill, .remoteServer, .unknown: false
    }
  }

  static func there(_ server: ExtensionLocalServer) -> [String] {
    let added = server.added
    var all = [
      listed("Starts", [server.commandLine.joined(separator: " ")].filter { !$0.isEmpty }),
      listed("May reach", added?.hosts ?? server.hosts), listed("Asks you for", server.secrets),
      "Runs in the bot’s own Mac alone, and gets no file of yours.",
    ].compactMap(\.self)
    guard let added else { return all }
    all.append("Its tools are added for \(Words.space(added.space)).")
    if added.older {
      all.append("They are still those of the version before.")
    }
    if let kept = listed("It also wanted to reach", added.refused) { all.append(kept) }
    if added.older || !added.refused.isEmpty {
      all.append(
        "A change needs your signature, and its key once more if it has one. Until then it works as it is."
      )
    }
    return all
  }

  static func adds(to space: Slug) -> String { "For \(Words.space(space))" }

  /// Why this one cannot be added.
  static func off(_ server: ExtensionLocalServer) -> String {
    server.cannot.flatMap(sentence) ?? notYet
  }
}
