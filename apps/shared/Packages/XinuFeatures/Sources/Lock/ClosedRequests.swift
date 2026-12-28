import Foundation
import Look
import Observation
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuStore
import XinuSync
import XinuVerify

/// What was asked for while the app was closed, and waits until the owner says whether it was them (R-704).
enum ClosedRequestsSurface: Surface {
  static let id = "closed_requests"
  static let opensAsPage = true
  static var page: SurfaceRoute { SurfaceRoute(surface: id) }

  @ViewBuilder static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    if let workspace = context.stage.host as? Workspace {
      ClosedRequestsPage(model: ClosedRequestsModel(workspace, stage: context.stage))
    }
  }
}

@MainActor @Observable
final class ClosedRequestsModel {
  /// An act that waits for the answer, as this device has checked it.
  struct Act {
    let card: CardRecord
    let approval: VerifiedApproval

    /// The page shows every word that would be signed. Then "It was me" signs it too; anything else has its own sheet,
    /// where the owner reads to the end before they sign.
    var isShownWhole: Bool {
      let content = approval.content
      return approval.choices.contains(.once) && !approval.floor && approval.earlier.isEmpty
        && content.tool != "draft_message" && ActionWords.attachments(content.target).isEmpty
        && (approval.payload.isEmpty || ShortText.of(approval.payloadText) != nil)
        && StrangeAddress.all(in: content, payload: approval.payloadText).isEmpty
    }
  }

  let workspace: Workspace
  let stage: Stage
  /// Nil until the Mac has said it.
  private(set) var requests: [ClosedRequest]?
  private(set) var acts: [ActionId: Act] = [:]
  private(set) var problem: String?
  private(set) var busy: String?
  /// What the owner called theirs on this page, with the talk in which it goes on.
  private(set) var goesOn: [(request: ClosedRequest, thread: ThreadId)] = []

  init(_ workspace: Workspace, stage: Stage) {
    (self.workspace, self.stage) = (workspace, stage)
  }

  func load() async {
    do {
      let all = try await workspace.closedRequests()
      let cards = try await workspace.store.doing(runs: [], actions: all.flatMap(\.actions)).cards
      acts = cards.compactMapValues { card in
        guard card.state == .open, let approval = try? verify(card) else { return nil }
        return Act(card: card, approval: approval)
      }
      requests = all
      problem = nil
    } catch is CancellationError {} catch { problem = Words.problem(error) }
  }

  func canAnswer(_ request: ClosedRequest) -> Bool { busy == nil && workspace.link.isLive }

  /// "It was me". One look answers the request and signs the acts that the page has shown whole.
  func claim(_ request: ClosedRequest) async {
    guard canAnswer(request) else { return }
    busy = request.id
    defer { busy = nil }
    problem = nil
    // What the owner has read, whatever comes in while they are looked at.
    let read = request.actions.map { acts[$0] }
    do {
      let thread = try await workspace.claim(request)
      requests?.removeAll { $0.id == request.id }
      goesOn.append((request, thread))
      await sign(read, in: thread)
    } catch DaemonError.refused(let body) where [.conflict, .notFound].contains(body.code) {
      await load()
      problem = "This was answered already, or it is no longer asked."
    } catch { problem = Words.problem(error) }
  }

  private func sign(_ read: [Act?], in thread: ThreadId) async {
    var left: [Act] = []
    var isElsewhere = false
    for act in read {
      guard let act else {
        isElsewhere = true
        continue
      }
      guard act.isShownWhole else {
        left.append(act)
        continue
      }
      do {
        try await workspace.decide(
          act.approval, .once, reason: ActionWords.prompt(act.approval.content),
          thread: act.card.threadId, card: act.card.id,
          ifStill: { [workspace] in
            try await workspace.store.card(act.card.id).map {
              $0.state == .open && $0.body == act.card.body
            } == true
          })
      } catch WorkspaceError.askedNoLonger {} catch { left.append(act) }
    }
    if left.count == 1, !isElsewhere {
      await stage.perform(.sign(.decision(left[0].approval, .once)), card: left[0].card)
    } else if !left.isEmpty || isElsewhere {
      // Their cards are in the talk, each with its own button.
      stage.talk = thread
    }
  }

  /// "Not me" needs nothing: it only takes something away.
  func deny(_ request: ClosedRequest) async {
    guard canAnswer(request) else { return }
    busy = request.id
    defer { busy = nil }
    problem = nil
    do {
      try await workspace.deny(request)
      requests?.removeAll { $0.id == request.id }
    } catch DaemonError.refused(let body) where [.conflict, .notFound].contains(body.code) {
      await load()
    } catch { problem = Words.problem(error) }
  }
}

struct ClosedRequestsPage: View {
  @State private var model: ClosedRequestsModel
  @Environment(\.botFaces) private var faces

  init(model: ClosedRequestsModel) { _model = State(initialValue: model) }

  private var workspace: Workspace { model.workspace }

  var body: some View {
    SidePage("What waits for you", id: "closed_requests", isList: true) {
      VStack(alignment: .leading, spacing: Space.l) {
        if let problem = model.problem, model.requests != nil {
          NoteLine(
            symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
          )
          .padding(.horizontal, Space.page).accessibilityIdentifier("closed_requests.problem")
        }
        if let requests = model.requests {
          if requests.isEmpty, model.goesOn.isEmpty { empty }
          ForEach(requests, id: \.id) { card($0) }
          if !model.goesOn.isEmpty { goesOn }
        } else if model.problem != nil || !workspace.link.isLive {
          Hero(
            .app, state: .asleep, title: Text("Not known right now"),
            line: Text(verbatim: model.problem ?? "Your Mac cannot be reached.")
          )
          .padding(.top, Space.xxl)
        } else {
          ComingRows("Loading what waits for you")
        }
      }
      .padding(.top, Space.s)
    }
    .refreshable { await model.load() }
    .rereads(workspace, model.stage) { await model.load() }
    .modifier(PinLayer(lock: workspace.lock, isMine: model.busy != nil))
  }

  private var empty: some View {
    Hero(
      .app, state: .done, title: Text("Nothing waits"),
      line: Text("What somebody asks for while your app is closed comes here first.")
    )
    .padding(.top, Space.xxl)
  }

  private func card(_ request: ClosedRequest) -> some View {
    VStack(alignment: .leading, spacing: Space.m) {
      HStack(alignment: .top, spacing: Space.m) {
        Tile(LockWords.symbol(request.way))
        CardHead(Text(MarkedText.attributed(request.who)), line: Text(verbatim: line(request)))
          .frame(maxWidth: .infinity, alignment: .leading)
      }
      Text(MarkedText.attributed(request.asks)).exactly().font(Letters.message)
        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Space.card).padding(.vertical, Space.m).ground(.bubble)
        .accessibilityIdentifier("closed_requests.asks")
      ForEach(request.actions, id: \.self) { act(model.acts[$0]) }
      ButtonRow {
        Pill("Not me", .pale, id: "closed_requests.deny.\(request.id)") {
          Task { await model.deny(request) }
        }
        Pill("It was me", id: "closed_requests.claim.\(request.id)") {
          Task { await model.claim(request) }
        }
      }
      .disabled(!model.canAnswer(request))
    }
    .foregroundStyle(Tint.ink)
    .padding(Space.l).ground(.card).padding(.horizontal, Space.l)
    .accessibilityElement(children: .contain)
    .accessibilityIdentifier("closed_requests.\(request.id)")
  }

  /// "By Siri, today 9:12, to Poppy".
  private func line(_ request: ClosedRequest) -> String {
    let bot = faces.first { $0.slug == request.bot }?.name ?? Words.space(request.bot)
    let when = Words.at(Date(millis: request.at), now: workspace.now())
    return "\(LockWords.way(request.way)) \(when), to \(bot)"
  }

  @ViewBuilder private func act(_ act: ClosedRequestsModel.Act?) -> some View {
    if let act {
      let content = act.approval.content
      let place = ActionWords.place(content.target)
      VStack(alignment: .leading, spacing: 0) {
        HStack(alignment: .firstTextBaseline, spacing: Space.s) {
          Image(systemName: ActionWords.symbol(content)).accessibilityHidden(true)
          Text(MarkedText.attributed(ActionWords.title(content))).exactly()
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(Letters.second.semibold)
        if act.isShownWhole {
          facts(act.approval, place)
        } else {
          if let place { Text(address: MarkedText.attributed(place.words)).font(Letters.second) }
          Text("You read it whole before you sign it.").font(Letters.small)
            .foregroundStyle(Tint.text2)
        }
      }
      .accessibilityIdentifier("closed_requests.act")
    } else {
      NoteLine(symbol: "ellipsis.circle", text: Text("Something waits for you in the chat."))
    }
  }

  /// Everything that "It was me" signs, as on the sheet.
  private func facts(
    _ approval: VerifiedApproval, _ place: (words: String, key: String?)?
  ) -> some View {
    Facts {
      if let text = ShortText.of(approval.payloadText) { SignedFact("What", text) }
      if let place, place.key == nil { SignedFact("Where", place.words) }
      if let account = ActionWords.account(approval.content.target) {
        SignedFact("Account", account)
      }
      ForEach(ActionWords.fields(approval.content)) { SignedFact($0) }
      SignedFact("On", ActionWords.machine(approval.content.machine))
      if let source = approval.taintSource { SignedFact("It had read", source) }
      if let disclosure = approval.disclosure { SignedFact("Would leave", disclosure) }
    }
  }

  private var goesOn: some View {
    VStack(alignment: .leading, spacing: 0) {
      GroupLabel("Goes on")
      ForEach(model.goesOn, id: \.request.id) { request, thread in
        Button {
          model.stage.talk = thread
        } label: {
          ListRow(Text(MarkedText.attributed(request.asks)), line: Text("It was you")) {
            Tile("checkmark")
          } end: {
            Text("Open")
          }
          .multilineTextAlignment(.leading)
        }
        .buttonStyle(RowStyle()).accessibilityIdentifier("closed_requests.open")
      }
    }
  }
}
