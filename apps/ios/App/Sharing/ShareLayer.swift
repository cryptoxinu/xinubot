import Look
import SwiftUI
import XinuCards
import XinuFeatures
import XinuProtocol
import XinuShared
import XinuSync

/// Lies over the open app and asks about each thing that was shared. Behind the lock there is nothing of it.
struct ShareLayer: ViewModifier {
  let desk: ShareDesk
  let client: Client

  private var isOpen: Bool { if case .open = client.phase { true } else { false } }

  func body(content: Content) -> some View {
    content
      .onChange(of: isOpen, initial: true) {
        if isOpen { Task { await desk.look() } } else { desk.close() }
      }
      .sheet(item: shown) { envelope in
        ShareSheet(envelope: envelope, desk: desk).id(envelope.id).sheetLook()
      }
      .sheet(isPresented: showsKept) {
        HandedOverSheet(kept: desk.kept) { desk.keptIsRead() }.sheetLook()
      }
      .alert("Xinu Bot", isPresented: saysAlone) {
        Button("OK") {}
      } message: {
        Text(desk.note ?? "")
      }
  }

  private var shown: Binding<ShareEnvelope?> {
    // Pulled down it is the same as "Later". The next one may have come already, and stays.
    Binding(get: { desk.shown }, set: { if $0 == nil, desk.shown != nil { desk.later() } })
  }

  /// It waits until each question about what goes to a bot is answered.
  private var showsKept: Binding<Bool> {
    Binding(
      get: { desk.shown == nil && !desk.kept.isEmpty }, set: { if !$0 { desk.keptIsRead() } })
  }

  /// While the sheet is there, it says this itself.
  private var saysAlone: Binding<Bool> {
    Binding(
      get: { desk.shown == nil && desk.kept.isEmpty && desk.note != nil },
      set: { if !$0, desk.shown == nil { desk.note = nil } })
  }
}

struct ShareSheet: View {
  let envelope: ShareEnvelope
  let desk: ShareDesk
  @State private var bot: Slug?
  @State private var space: Slug?

  init(envelope: ShareEnvelope, desk: ShareDesk) {
    self.envelope = envelope
    self.desk = desk
    let first =
      desk.bots.first { $0.slug == envelope.bot } ?? desk.bots.first(where: \.primary)
      ?? desk.bots.first
    _bot = State(initialValue: first?.slug)
    _space = State(initialValue: first?.usualSpace)
  }

  private var picked: BotRecord? { desk.bots.first { $0.slug == bot } }

  var body: some View {
    FittedSheet(id: "shared") {
      VStack(alignment: .leading, spacing: Space.m) {
        Text("Send this to a bot?").font(Letters.question).accessibilityAddTraits(.isHeader)
        if !envelope.comment.isEmpty {
          Text(envelope.comment).font(Letters.message).accessibilityIdentifier("shared.comment")
        }
        ForEach(Array(envelope.items.enumerated()), id: \.offset) { SharedRow(item: $1) }
        choices
        if let note = desk.note {
          Text(note).font(Letters.second).foregroundStyle(Tint.text2)
            .accessibilityIdentifier("shared.note")
        }
      }
    } foot: { _ in
      VStack(spacing: Space.s) {
        Pill(
          desk.isSending ? "Sending…" : "Send", size: .large, id: "shared.send"
        ) {
          guard let bot, let space else { return }
          Task { await desk.send(to: bot, in: space) }
        }
        .disabled(bot == nil || space == nil || desk.isSending)
        Pill("Later", .pale, size: .large, id: "shared.later") { desk.later() }
          .disabled(desk.isSending)
        HStack(spacing: Space.s) {
          Pill("Delete", .pale, id: "shared.delete") { desk.delete() }
          if desk.others > 0 {
            Pill("Forget what was shared", .pale, id: "shared.forget") { desk.forgetAll() }
          }
        }
        .disabled(desk.isSending)
      }
    }
    .interactiveDismissDisabled(desk.isSending)
  }

  /// The bot and the space are always named, also when there is only one of them.
  @ViewBuilder private var choices: some View {
    title("Bot")
    ForEach(desk.bots, id: \.slug) { one in
      AnswerRow(Text(one.name), isPicked: one.slug == bot, id: "shared.bot.\(one.slug)") {
        bot = one.slug
        if space.map(one.spaces.contains) != true { space = one.usualSpace }
      }
    }
    if let picked {
      title("Space")
      ForEach(picked.spaces, id: \.self) { one in
        AnswerRow(Text(Words.space(one)), isPicked: one == space, id: "shared.space.\(one)") {
          space = one
        }
      }
    }
  }

  private func title(_ words: LocalizedStringKey) -> some View {
    Text(words).font(Letters.second.semibold).foregroundStyle(Tint.ink)
      .accessibilityAddTraits(.isHeader).padding(.top, Space.s)
  }
}
