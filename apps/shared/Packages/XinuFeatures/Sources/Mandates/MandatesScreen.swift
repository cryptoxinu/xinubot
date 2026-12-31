import Look
import SwiftUI
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync
import XinuVerify

/// The same page over a signing sheet, where something has to come off first (L42c).
public enum MandatesSurface: Surface {
  public static let id = "mandates"

  public static func screen(
    _ parameters: [String: String], _ context: SurfaceContext
  ) -> some View {
    MandatesScreen(stage: context.stage, bots: [], isSheet: true)
  }
}

/// What the bots may do alone, one block for each piece of work, with "Stop" on each.
struct MandatesScreen: View {
  private let stage: Stage
  private let bots: [BotFace]
  private let isSheet: Bool
  @State private var model: MandatesModel
  @State private var asked: Asked?
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var textSize

  /// Less is allowed at once, but to get it back takes a signature, so each is asked once.
  private enum Asked {
    case stop(MandateView)
    case remove(MandateTermView, MandateView)
  }

  init(stage: Stage, bots: [BotFace], isSheet: Bool = false) {
    self.stage = stage
    self.bots = bots
    self.isSheet = isSheet
    _model = State(initialValue: MandatesModel(host: stage.host))
  }

  var body: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 0) {
        if let problem = model.problem {
          NoteLine(
            symbol: "exclamationmark.triangle", text: Text(verbatim: problem), tint: Tint.danger
          )
          .padding(.horizontal, Space.page).padding(.top, Space.m)
        }
        if !model.isLoaded, model.problem == nil { ComingRows("The list is on its way") }
        if isEmpty, textSize.isAccessibilitySize { nothing }
        if let workspace = textWorkspace {
          TextOrdersList(workspace: workspace, stage: stage, orders: workspace.textOrders)
        }
        blocks
        if !model.over.isEmpty {
          GroupLabel("Earlier")
          ForEach(model.over, id: \.mandateId) { mandate in
            ListRow(
              Text(MarkedText.attributed(mandate.purpose)).exactly(),
              line: Text(verbatim: MandateWords.state(mandate, now: .now)),
              picture: { Avatar(face(mandate.bot), state: .asleep, size: Size.Avatar.list) })
          }
        }
      }
      .padding(.bottom, Space.xxl)
    }
    .accessibilityIdentifier("mandates")
    .overlay {
      if isEmpty, !textSize.isAccessibilitySize { nothing.padding(.bottom, Size.emptyLift) }
    }
    .safeAreaBar(edge: .top, spacing: 0) { header }
    .background(isSheet ? Tint.raised : Tint.canvas)
    .refreshable { await model.load() }
    // The page may be there before the connection is, so each connection reads anew.
    .task(id: stage.host.link.isLive) {
      if stage.host.link.isLive || stage.host.link.isOutOfReach { await model.load() }
    }
    // A sheet that was signed over this page is on it at once.
    .onChange(of: stage.signing == nil) { _, isOver in
      if isOver { Task { await model.load() } }
    }
    .confirmationDialog(
      question, isPresented: isAsked, titleVisibility: .visible, presenting: asked
    ) { asked in
      switch asked {
      case .stop(let mandate):
        Button("Stop", role: .destructive) { Task { await model.stop(mandate) } }
          .accessibilityIdentifier("mandates.stop.confirm")
      case .remove(let term, let mandate):
        Button("Take back") {
          Task { await model.remove(term, from: mandate) }
        }
        .accessibilityIdentifier("mandates.remove.confirm")
      }
    } message: { asked in
      switch asked {
      case .stop: Text("Nothing more is done under it. To start again you sign a new one.")
      case .remove: Text("From now on you are asked each time.")
      }
    }
  }

  private var question: LocalizedStringKey {
    if case .remove = asked { "Take this back?" } else { "Stop this?" }
  }

  private var isAsked: Binding<Bool> {
    Binding(get: { asked != nil }, set: { if !$0 { asked = nil } })
  }

  private var header: some View {
    HeaderBar {
      if isSheet {
        RoundButton("Close", "xmark", id: "mandates.done") { dismiss() }
      } else if Compat.isPhone {
        RoundButton("Back", "chevron.left", id: "header.back") { dismiss() }
      }
      TitlePill("Without asking")
    }
    .padding(.top, isSheet ? Space.l : 0).padding(.bottom, Space.tight)
  }

  /// When You has no Lock page, the owner can still stop texts here.
  private var textWorkspace: Workspace? {
    guard !isSheet, let workspace = stage.host as? Workspace, !workspace.isTryOut,
      workspace.lock?.known == nil
    else { return nil }
    return workspace
  }

  private var isEmpty: Bool {
    model.isLoaded && model.mandates.isEmpty && model.waiting.isEmpty
      && textWorkspace?.textOrders.cards.isEmpty != false
      && textWorkspace?.textOrders.couldNotRead != true
      && textWorkspace?.textOrders.unlistedStop == nil
  }

  private var nothing: some View {
    Hero(
      bots.first ?? .app, state: .idle, title: Text("Your bots ask first"),
      line: Text("What you always allow, or allow for a piece of work, shows up here."))
  }

  private func face(_ slug: Slug) -> BotFace {
    bots.first { $0.slug == slug } ?? BotFace(slug: slug, name: Words.space(slug))
  }

  // MARK: One piece of work

  @ViewBuilder private var blocks: some View {
    ForEach(model.waiting) { sheet in
      offered(sheet)
      if sheet.id != model.waiting.last?.id || !model.working.isEmpty { line }
    }
    ForEach(model.working, id: \.mandateId) { mandate in
      block(mandate)
      if mandate.mandateId != model.working.last?.mandateId { line }
    }
  }

  private var line: some View { Hairline().padding(.horizontal, Space.page) }

  private func offered(_ sheet: VerifiedOffer) -> some View {
    let bot = face(sheet.sheet.bot)
    return VStack(alignment: .leading, spacing: 0) {
      head(bot, .needs, note: "Waits for you")
      Text(MarkedText.attributed(MandateWords.title(sheet.offer, bot: bot.name, now: .now)))
        .exactly().font(Letters.lead).padding(.top, Space.ten)
      Text(MarkedText.attributed(sheet.sheet.purpose)).exactly().font(Letters.second)
        .foregroundStyle(Tint.text2)
      Pill(id: "mandates.review.\(sheet.id)") {
        Task { await stage.perform(.sign(.mandate([sheet])), card: nil) }
      } words: {
        Text(verbatim: MandateWords.act([sheet.offer]))
      }
      .frame(maxWidth: .infinity, alignment: .trailing).padding(.top, Space.m)
    }
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.page).padding(.vertical, Space.l)
  }

  private func block(_ mandate: MandateView) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        head(
          face(mandate.bot), mandate.state == .inForce ? .idle : .asleep,
          note: Words.space(mandate.space))
        Text(MarkedText.attributed(mandate.purpose)).exactly().font(Letters.lead)
          .padding(.top, Space.ten)
        Text(verbatim: MandateWords.state(mandate, now: .now)).font(Letters.second)
          .foregroundStyle(Tint.text2)
      }
      .accessibilityElement(children: .combine)
      if let edit = model.edit, edit.mandate == mandate {
        MandateEditor(
          edit: Binding(get: { model.edit ?? edit }, set: { model.edit = $0 }), now: .now
        ) {
          model.edit = nil
        } keep: {
          keep()
        }
        .padding(.top, Space.m)
      } else {
        standing(mandate)
      }
    }
    .foregroundStyle(Tint.ink)
    .disabled(model.busy != nil)
    .padding(.horizontal, Space.page).padding(.vertical, Space.l)
  }

  private func keep() {
    Task {
      guard let edit = model.edit, let sheet = await model.keep(edit) else { return }
      await stage.perform(.sign(.mandate([sheet])), card: nil)
      await model.load()
    }
  }

  /// Each thing that it may do with a way to take it off, and what is left of the numbers.
  private func standing(_ mandate: MandateView) -> some View {
    VStack(alignment: .leading, spacing: 0) {
      VStack(alignment: .leading, spacing: 0) {
        ForEach(mandate.terms, id: \.grant.grantId) { term in
          HStack(spacing: Space.s) {
            Text(address: MarkedText.attributed(MandateWords.term(term))).font(Letters.second)
              .frame(maxWidth: .infinity, alignment: .leading)
            RoundButton(
              "Take back", "xmark", place: .bare, id: "mandates.remove.\(term.grant.grantId)"
            ) { asked = .remove(term, mandate) }
          }
          .padding(.vertical, Space.s).frame(minHeight: Size.touch)
          if term.grant.grantId != mandate.terms.last?.grant.grantId { Hairline() }
        }
      }
      .padding(.leading, Space.card)
      .ground(.field)
      .padding(.top, Space.m)
      Acts {
        Text(verbatim: MandateWords.left(mandate)).font(Letters.small).foregroundStyle(Tint.text2)
      } words: {
        // One that rests goes on only as it was signed.
        if mandate.state == .inForce {
          WordButton("Change", .ink, id: "mandates.change.\(mandate.mandateId)") {
            model.edit = MandateEdit(mandate)
          }
        }
      } main: {
        WordButton("Stop", .danger, id: "mandates.stop.\(mandate.mandateId)") {
          asked = .stop(mandate)
        }
      }
      .padding(.top, Space.m)
    }
  }

  private func head(_ bot: BotFace, _ state: AvatarState, note: String) -> some View {
    HStack(spacing: Space.ten) {
      Avatar(bot, state: state, size: Size.Avatar.inbox)
      Text(verbatim: bot.name).font(Letters.message.medium).nameLines()
        .frame(maxWidth: .infinity, alignment: .leading)
      Text(verbatim: note).font(Letters.small).foregroundStyle(Tint.text2)
    }
  }
}
