import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol

/// The one sheet of the page. What it shows changes with each step, and it is as high as what it says.
struct ConnectionSheet: View {
  let flow: ConnectionFlow
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    page
      // A browser that starts takes its time, and nobody has to wait for it.
      .disabled(flow.isBusy && !flow.isOpeningSite)
      .onChange(of: flow.isDone) { _, isDone in if isDone { dismiss() } }
      .onDisappear { flow.closed() }
      .accessibilityElement(children: .contain).accessibilityIdentifier("connection.sheet")
  }

  @ViewBuilder private var page: some View {
    switch flow.page {
    case .service(AddByAddress.service): AddByAddress(flow: flow)
    case .service(AddSite.service):
      // Without the service in the list there is no way in, whatever opened this.
      if let notThere = flow.notThere {
        SaidPage(flow: flow, words: notThere)
      } else {
        AddSite(flow: flow)
      }
    case .service:
      if let service = flow.service {
        if service.available {
          ServicePage(flow: flow, service: service)
        } else {
          ClosedPage(flow: flow, service: service)
        }
      } else if let notThere = flow.notThere {
        SaidPage(flow: flow, words: notThere)
      }
    case .work: if let service = flow.service { WorkPage(flow: flow, service: service) }
    case .detail:
      if let notThere = flow.notThere {
        SaidPage(flow: flow, words: notThere)
      } else {
        DetailPage(flow: flow)
      }
    case .guide: GuidePage(flow: flow)
    case .key: KeyPage(flow: flow)
    case .tools: ToolsPage(flow: flow)
    case .bots: SiteBotsPage(flow: flow)
    case .waiting where flow.row?.isSite == true: SiteOpeningPage(flow: flow)
    case .waiting: WaitingPage(name: flow.name)
    case .strange(let site):
      LookAlikeSheet([site]) {
        flow.close()
      } insist: {
        Task { await flow.insist(on: site) }
      }
    case .choice(let asked): ChoicePage(flow: flow, asked: asked)
    case .unanswered: UnansweredPage(flow: flow)
    case .connected(let account, let item):
      ConnectedPage(flow: flow, account: account, item: item)
    case .trouble(let trouble): TroublePage(flow: flow, trouble: trouble)
    case .confirmRemoval(let part): RemovalPage(flow: flow, part: part)
    case .removed(let removed): RemovedPage(flow: flow, removed: removed)
    case .said(let words): SaidPage(flow: flow, words: words)
    }
  }
}

/// One sentence, and nothing to choose.
private struct SaidPage: View {
  let flow: ConnectionFlow
  let words: String

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      Say(words, colour: Tint.ink)
    } buttons: {
      BigPill("OK", id: "connection.ok") { flow.close() }
    }
  }
}

/// What a bot could do with this service, and the one tap that connects it.
private struct ServicePage: View {
  @Bindable var flow: ConnectionFlow
  let service: ServiceView

  var body: some View {
    AskSheet {
      VaultFace(service: service.name)
      HeroWords(title: Text(verbatim: service.name).exactly(), line: nil)
      if let parts = service.parts {
        SuiteSentence(parts: parts, leftOut: $flow.leftOut)
        // Of the parts that are still in the sentence.
        let asks = parts.filter { !flow.leftOut.contains($0.id) }.flatMap(\.can.asks)
        if let first = ConnectionWords.asksFirst(asks) { Say(first) }
      } else if let can = service.can {
        Say(ConnectionWords.reads(can), colour: Tint.ink)
      }
      ForEach(before, id: \.self) { Say($0, font: Letters.second) }
    } buttons: {
      ForEach(flow.spaces, id: \.self) { space in
        BigPill(
          ConnectionWords.connect(to: space), space == flow.spaces.first ? .main : .pale,
          id: "connect.\(space)"
        ) { await flow.connect(to: space) }
      }
      if service.canRemove == true {
        WordButton("Remove", .danger, id: "service.remove") { Task { await flow.removeService() } }
      }
    }
  }

  /// Said before the first tap, whenever there is more to it than a sign-in.
  private var before: [String] {
    [ConnectionWords.setup(service), service.note, ConnectionWords.lasts(service)]
      .compactMap(\.self)
  }
}

/// Before the first account at work: whom it may need. The owner can ask them now, or try it first.
private struct WorkPage: View {
  let flow: ConnectionFlow
  let service: ServiceView

  var body: some View {
    AskSheet {
      VaultFace(service: service.name)
      Say(service.workNote ?? "", font: Letters.note, colour: Tint.ink)
    } buttons: {
      BigPill("Continue", id: "work.continue") { await flow.connect(to: "work") }
      CopyRequest(flow: flow, kind: .pale)
      WordButton("Cancel", id: "connection.not_now") { flow.close() }
    }
  }
}

/// The window was closed without an answer.
private struct UnansweredPage: View {
  let flow: ConnectionFlow

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      Say(ConnectionWords.unanswered, font: Letters.note, colour: Tint.ink)
    } buttons: {
      BigPill("Try again", id: "help.again") { await flow.signInOnceMore() }
      BigPill("My organisation did not allow it", .pale, id: "help.organisation") {
        await flow.organisationRefused()
      }
      WordButton("Not now", id: "connection.not_now") { flow.close() }
    }
  }
}

private struct WaitingPage: View {
  let name: String

  var body: some View {
    AskSheet {
      Avatar(.app, state: .working, size: Size.Avatar.sheet)
      HeroWords(title: Text(verbatim: name).exactly(), line: nil)
      Say("Sign in at \(name). Xinu Bot looks whether it works as soon as you are back.")
    } buttons: {
      EmptyView()
    }
  }
}

/// Which account it is, and the newest thing in it: what proves to the owner that it is the right one.
private struct ConnectedPage: View {
  let flow: ConnectionFlow
  let account: String
  let item: String

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      VStack(spacing: Space.m) {
        HeroWords(title: Text("Connected"), line: Text(address: account))
        if !item.isEmpty { Say("Latest: \(item)", colour: Tint.ink) }
      }
      .accessibilityElement(children: .ignore).accessibilityAddTraits(.words)
      .accessibilityLabel(Text(verbatim: ConnectionWords.connected(account, item)))
      ForEach(PartTrouble.all(flow), id: \.part.id) { trouble in
        Say(trouble.sentence, font: Letters.second)
        WordButton(.ink, id: "allow.\(trouble.part.id)") {
          Task { await trouble.help(flow) }
        } words: {
          Text(verbatim: trouble.act).exactly()
        }
      }
    } buttons: {
      BigPill("Done", id: "connection.done") { flow.close() }
    }
  }
}

/// A part of a suite that the service left out, while the rest works (rule 43).
@MainActor
struct PartTrouble {
  let part: ConnectionPart
  let sentence: String
  let act: String

  static func all(_ flow: ConnectionFlow) -> [Self] {
    (flow.row?.parts ?? []).compactMap { part in
      switch part.reason {
      case "more_access_needed" where part.words != "working":
        Self(
          part: part, sentence: ConnectionWords.notAllowed(flow.name, part.name),
          act: "Allow at \(flow.name)")
      case "access_unknown":
        Self(
          part: part, sentence: ConnectionWords.unknown(flow.name, part.name), act: "Check again")
      default: nil
      }
    }
  }

  func help(_ flow: ConnectionFlow) async {
    if part.reason == "access_unknown" { await flow.check() } else { await flow.allow(part.id) }
  }
}

/// One sentence about what went wrong, and what helps.
private struct TroublePage: View {
  let flow: ConnectionFlow
  let trouble: ConnectionFlow.Trouble

  var body: some View {
    AskSheet {
      VaultFace(service: flow.name)
      Say(trouble.sentence, font: Letters.note, colour: Tint.ink)
    } buttons: {
      Help(flow: flow, act: trouble.act)
      WordButton("Not now", id: "connection.not_now") { flow.close() }
    }
  }
}

/// The button for a reason.
struct Help: View {
  let flow: ConnectionFlow
  let act: ConnectionFlow.Act?

  var body: some View {
    switch act {
    case .signIn: BigPill("Sign in", id: "help.sign_in") { await flow.signIn() }
    case .tryAgain: BigPill("Try again", id: "help.again") { await again() }
    case .allow(let part):
      BigPill("Allow at \(flow.name)", id: "help.allow") { await flow.allow(part) }
    case .checkAgain: BigPill("Check again", id: "help.check") { await flow.check() }
    case .tryNow: BigPill("Try now", id: "help.now") { await flow.check() }
    case .startSetup: BigPill("Start setup", id: "help.setup") { flow.show(.guide) }
    case .seeWhy: BigPill("See why", id: "help.why") { flow.show(.guide) }
    case .enterKey: BigPill("Paste key", id: "help.key") { flow.show(.key) }
    case .show(let account): BigPill("Show it", id: "help.show") { flow.show(account: account) }
    case .changeAddress:
      BigPill("Change the address", id: "help.address") { flow.changeAddress() }
      // It may be there by now.
      BigPill("Try again", .pale, id: "help.again") { await flow.check() }
      if flow.page != .detail { remove }
    case .remove: remove
    case .openBackup: BigPill("Open Backup", id: "help.backup") { flow.openBackup() }
    case .administrator(let parts): Administrator(flow: flow, parts: parts)
    case nil: EmptyView()
    }
  }

  private var remove: some View {
    WordButton("Remove", .danger, id: "help.remove") { flow.show(.confirmRemoval(part: nil)) }
  }

  private func again() async {
    guard let row = flow.row else { return flow.close() }
    if row.words == .working { flow.show(.detail) } else { await flow.repair() }
  }
}

private struct Administrator: View {
  let flow: ConnectionFlow
  let parts: [ConnectionFlow.Blocked]

  var body: some View {
    CopyRequest(flow: flow)
    // They may have allowed it by now, and only a new sign-in shows that.
    BigPill("Try again", .pale, id: "help.again") { await flow.signInOnceMore() }
    // Of a suite with one part nothing would be left.
    if let all = flow.row?.parts?.count, parts.count < all || all > 1 {
      ForEach(parts, id: \.id) { part in
        BigPill(
          "Connect without \(ConnectionWords.small(part.name))", .pale,
          id: "help.without.\(part.id)"
        ) { await flow.connect(without: part.id) }
      }
    }
  }
}

/// What the owner sends to whoever runs their organisation.
private struct CopyRequest: View {
  let flow: ConnectionFlow
  var kind = PillKind.main
  @State private var isCopied = false

  var body: some View {
    BigPill(isCopied ? "Copied" : "Copy request", kind, id: "help.request") {
      Compat.copy(ConnectionWords.request(flow.service, name: flow.name))
      isCopied = true
    }
  }
}

private struct RemovalPage: View {
  let flow: ConnectionFlow
  let part: AccountId?

  var body: some View {
    let name = flow.row?.parts?.first { $0.id == part }?.name
    AskSheet {
      VaultFace(service: flow.name)
      HeroWords(
        title: Text(verbatim: "Remove \(name.map(ConnectionWords.small) ?? flow.name)?").exactly(),
        line: Text(
          verbatim: name == nil
            ? ConnectionWords.removal(flow.name, flow.row?.label, stays: flow.row?.stays)
            : "Your bots lose it at once. What they have read stays."
        ).exactly())
    } buttons: {
      BigPill("Remove", .danger, id: "connection.remove_now") { await flow.remove(part) }
      BigPill("Keep", .pale, id: "connection.keep") { flow.show(.detail) }
    }
  }
}

/// It is gone, and what was read there is not. That goes only when the owner says so, with their signature.
private struct RemovedPage: View {
  let flow: ConnectionFlow
  let removed: ConnectionFlow.Removed

  var body: some View {
    AskSheet {
      VaultFace(service: removed.service)
      HeroWords(
        title: flow.isRemoving(removed) ? Text("Removing…") : Text("Removed"),
        line: Text(verbatim: ConnectionWords.leftBehind(removed.service, removed.part)).exactly())
    } buttons: {
      BigPill("Done", id: "connection.done") { flow.close() }
      WordButton("Also delete what it read", .danger, id: "connection.forget") {
        flow.forget(removed)
      }
    }
  }
}
