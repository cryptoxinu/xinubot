import Look
import SwiftUI
import XinuCards
import XinuProtocol
import XinuVerify

/// How a connection is, what it may do, and the five things that can be done with it (rule 2).
struct DetailPage: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      if let row = flow.row {
        VaultFace(service: flow.name)
        HeroWords(
          title: Text(address: row.label),
          line: Text(verbatim: place(row)).exactly())
        Say(ConnectionWords.state(row, flow), colour: Tint.ink)
        if row.pendingId != nil, row.words == .working {
          Say(ConnectionWords.toolsWait, font: Letters.second)
        }
        if let note = row.note { NoteLines(note: note, place: row.noteWhere) }
        if row.words != .removing { facts(row) }
        if let codes = row.codesFor, row.words != .removing { CodeRows(flow: flow, codes: codes) }
        if flow.showsChats { ChatRows(flow: flow) }
      } else {
        ComingRows("Loading this connection")
      }
    } buttons: {
      if let row = flow.row, row.words != .removing { DetailActs(flow: flow, row: row) }
    }
  }

  /// A site at which nobody was seen yet has only its own name.
  private func place(_ row: ConnectionView) -> String {
    let space = Words.space(row.space)
    return row.isSite && row.label == flow.name ? space : "\(flow.name) · \(space)"
  }

  @ViewBuilder private func facts(_ row: ConnectionView) -> some View {
    VStack(spacing: Space.xs) {
      Say(ConnectionWords.reads(row.can, works: row.words == .working), font: Letters.second)
      Say(ConnectionWords.bots(row.bots.map { flow.model.bots[$0] ?? $0 }), font: Letters.second)
    }
    if let parts = row.parts, row.words != .notFinished {
      VStack(spacing: 0) {
        ForEach(parts, id: \.id) {
          ConnectionPartRow(flow: flow, part: $0, isAlone: parts.count == 1)
        }
        ForEach(missing(row), id: \.id) { part in
          Hairline()
          HStack(spacing: Space.m) {
            Text(verbatim: ConnectionWords.more(flow.name, part.name)).exactly()
              .font(Letters.second).foregroundStyle(Tint.text2)
              .frame(maxWidth: .infinity, alignment: .leading)
            Pill(.pale, size: .small, id: "add.\(part.id)") {
              Task { await flow.add(part: part.id) }
            } words: {
              Text(verbatim: "Add \(ConnectionWords.small(part.name))")
            }
          }
          .padding(.vertical, Space.ten)
        }
      }
    }
  }

  private func missing(_ row: ConnectionView) -> [ServicePart] {
    (flow.service?.parts ?? []).filter { row.canAdd?.contains($0.id) == true }
  }
}

/// What seldom matters is said shortly. The way there comes when the owner asks for it, in the place of the question.
private struct NoteLines: View {
  let note: String
  let place: String?
  @State private var isAsked = false

  var body: some View {
    VStack(spacing: Space.xs) {
      Say(note, font: Letters.second)
      if let place {
        if isAsked {
          Say(place, font: Letters.second, colour: Tint.ink)
            .accessibilityIdentifier("connection.note_where")
        } else {
          WordButton("Where to find it", id: "connection.note_ask") { isAsked = true }
        }
      }
    }
  }
}

private struct ConnectionPartRow: View {
  let flow: ConnectionFlow
  let part: ConnectionPart
  /// The last part goes with the whole connection.
  let isAlone: Bool
  @Environment(\.dynamicTypeSize) private var textSize

  var body: some View {
    let names =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0))
      : AnyLayout(HStackLayout(spacing: Space.m))
    let trouble = PartTrouble.all(flow).first { $0.part.id == part.id }
    VStack(alignment: .leading, spacing: Space.xs) {
      Hairline()
      HStack(spacing: Space.m) {
        names {
          Text(verbatim: part.name).exactly().font(Letters.message.medium)
            .foregroundStyle(Tint.ink).frame(maxWidth: .infinity, alignment: .leading)
          Text(state).font(Letters.second).foregroundStyle(Tint.text2)
        }
        WordMenu(id: "part.menu.\(part.id)") {
          if part.paused {
            Button("Resume") { Task { await flow.resume(part.id) } }
          } else {
            Button("Pause") { Task { await flow.pause(part.id) } }
            if part.words == "working", let edits = part.edits {
              if edits == .on {
                Button("Only read") { Task { await flow.letEdit(part.id, false) } }
              } else {
                Button("Let bots edit") { Task { await flow.letEdit(part.id, true) } }
              }
            }
          }
          if !isAlone {
            Button("Remove", role: .destructive) { flow.show(.confirmRemoval(part: part.id)) }
          }
        } words: {
          Image(systemName: "ellipsis").accessibilityLabel(Text(verbatim: "More for \(part.name)"))
        }
      }
      .padding(.vertical, Space.xs)
      if let trouble {
        HStack(alignment: .firstTextBaseline, spacing: Space.m) {
          Text(verbatim: trouble.sentence).exactly().font(Letters.second)
            .foregroundStyle(Tint.text2).frame(maxWidth: .infinity, alignment: .leading)
          WordButton(.ink, id: "allow.\(part.id)") {
            Task { await trouble.help(flow) }
          } words: {
            Text(verbatim: trouble.act).exactly()
          }
        }
        .padding(.bottom, Space.s)
      }
    }
  }

  private var state: LocalizedStringKey {
    if part.paused { return "Paused" }
    return switch part.words {
    case "working": part.edits == .on ? "Reads and edits" : "On"
    case "paused": "Paused with the rest"
    case "removing": "Removing"
    default: "Off"
    }
  }
}

private struct DetailActs: View {
  let flow: ConnectionFlow
  let row: ConnectionView

  var body: some View {
    if row.words == .notFinished {
      if row.on == nil {
        switch row.reason.flatMap({ flow.act(for: $0) }) {
        case .changeAddress: Help(flow: flow, act: .changeAddress)
        case .tryNow: Help(flow: flow, act: .tryNow)
        case .remove: EmptyView()
        default: BigPill("Continue", id: "connection.continue") { await flow.repair() }
        }
      }
      WordButton("Remove", .danger, id: "connection.remove") {
        flow.show(.confirmRemoval(part: nil))
      }
    } else {
      if row.words == .needsYou, let reason = row.reason {
        Help(flow: flow, act: flow.act(for: reason))
      } else if row.words == .needsYou || endsSoon {
        Help(flow: flow, act: .signIn)
      }
      if row.isSite {
        if row.botsKey != nil {
          BigPill("Choose who may use it", .pale, id: "connection.bots") { flow.show(.bots) }
        }
      } else if row.settings != nil, !row.paused, row.words == .working {
        if row.pendingId != nil {
          BigPill("Look at its tools", id: "connection.tools") { await flow.lookAtTools() }
        } else {
          BigPill("Tools", .pale, id: "connection.tools") { await flow.lookAtTools() }
        }
      }
      if row.hasConversations == true, !row.paused, row.words == .working {
        BigPill("Conversations", .pale, id: "connection.conversations") {
          await flow.lookAtConversations()
        }
      }
      ButtonRow {
        if row.paused {
          Pill("Resume", symbol: "faceid", .main, id: "connection.resume") {
            Task { await flow.resume() }
          }
          .frame(maxWidth: .infinity)
        } else {
          // Only its page can tell whether somebody is still signed in at a site.
          if !row.isSite {
            Pill("Check now", .pale, id: "connection.check") { Task { await flow.check() } }
              .frame(maxWidth: .infinity)
          }
          Pill("Pause", .pale, id: "connection.pause") { Task { await flow.pause() } }
            .frame(maxWidth: .infinity)
        }
      }
      if row.isSite, flow.model.site != nil {
        WordButton("Add another account", id: "connection.another") {
          flow.show(.service(AddSite.service))
        }
      }
      ButtonRow {
        switch flow.service?.signIn {
        case .oauth where !endsSoon && row.words != .needsYou,
          .liveView where row.isSite && !row.paused && row.words != .needsYou:
          WordButton("Sign in again", id: "connection.sign_in") { Task { await flow.signIn() } }
            .frame(maxWidth: .infinity)
        case .key where row.words != .needsYou:
          WordButton("Paste a new key", id: "connection.new_key") { flow.show(.key) }
            .frame(maxWidth: .infinity)
        default: EmptyView()
        }
        WordButton("Remove", .danger, id: "connection.remove") {
          flow.show(.confirmRemoval(part: nil))
        }
        .frame(maxWidth: .infinity)
      }
    }
  }

  private var endsSoon: Bool { row.ends(within: 3, of: flow.model.host.now()) != nil }
}

extension ConnectionWords {
  static func bots(_ names: [String]) -> String {
    switch names.count {
    case 0: "No bot may use it yet."
    case 1: "\(names[0]) may use it."
    default:
      "\(names.formatted(.list(type: .and).locale(Locale(identifier: "en")))) may use it."
    }
  }

  /// The one sentence that says how a connection is.
  @MainActor static func state(_ row: ConnectionView, _ flow: ConnectionFlow) -> String {
    let now = flow.model.host.now()
    if row.next == .choose, let device = row.on { return chooseOn(device) }
    switch row.words {
    case .removing: return removing(flow.name)
    case .paused:
      let why = row.reason == "issuer_changed" ? flow.sentence("issuer_changed") : "Paused."
      return "\(why) \(resuming(flow.name))"
    case .notFinished where row.isSite && row.reason == nil: return SiteWords.nobody
    case .notFinished: return row.reason.map { flow.sentence($0) } ?? notFinished
    case .needsYou: return flow.sentence(row.reason ?? "expired")
    case .working, .unknown:
      if let end = row.ends(within: 3, of: now) {
        return ahead(flow.name, day(end))
      }
      if row.reason == "catching_up" { return "Catching up." }
      if row.isSite { return SiteWords.signedIn }
      let works = works(flow.name, row.parts)
      return row.lastSync.map { "\(works) Last looked \(Words.at(Date(millis: $0), now: now))." }
        ?? works
    }
  }
}
