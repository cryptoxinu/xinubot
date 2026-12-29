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

/// What was shared, as it will stand in the talk, and below it the bots. A tap on one picks it, and the one large button
/// says to whom it goes.
struct ShareSheet: View {
  let envelope: ShareEnvelope
  let desk: ShareDesk
  @State private var bot: Slug?
  @State private var space: Slug?
  @Environment(\.dynamicTypeSize) private var textSize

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
      VStack(alignment: .leading, spacing: Space.page) {
        Text("Who should get this?").font(Letters.question).accessibilityAddTraits(.isHeader)
        SharedThings(envelope.items, comment: envelope.comment)
        VStack(alignment: .leading, spacing: Space.m) {
          faces
          if let picked { spaces(of: picked) }
        }
        doubts
      }
    } foot: { _ in
      VStack(spacing: Space.s) {
        Pill(size: .large, id: "shared.send") {
          guard let bot, let space else { return }
          Task { await desk.send(to: bot, in: space) }
        } words: {
          sendWords
        }
        .disabled(picked == nil || space == nil || desk.isSending)
        words.disabled(desk.isSending)
      }
      .padding(.top, Space.m)
    }
    .interactiveDismissDisabled(desk.isSending)
    .modifier(PinLayer(desk.pin))
  }

  /// It always names the bot, also when there is only one.
  private var sendWords: Text {
    if desk.isSending { return Text("Sending…") }
    guard let picked else { return Text("Send") }
    return desk.asks.isEmpty ? Text("Send to \(picked.name)") : Text("Send anyway")
  }

  private var words: some View {
    let row =
      textSize.isAccessibilitySize
      ? AnyLayout(VStackLayout(spacing: Space.xs)) : AnyLayout(HStackLayout(spacing: Space.xl))
    return row {
      WordButton("Later", id: "shared.later") { desk.later() }
      if desk.others > 0 {
        WordButton("Delete all", .danger, id: "shared.forget") { desk.forgetAll() }
      }
      WordButton("Delete", .danger, id: "shared.delete") { desk.delete() }
    }
  }

  // MARK: To whom

  private var faces: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: Space.xs) {
          ForEach(desk.bots, id: \.slug) { one in
            Button {
              bot = one.slug
              if space.map(one.spaces.contains) != true { space = one.usualSpace }
            } label: {
              face(one, isPicked: one.slug == bot)
            }
            .buttonStyle(RowStyle())
            .accessibilityLabel(Text(verbatim: one.name))
            .accessibilityAddTraits(one.slug == bot ? .isSelected : [])
            .accessibilityIdentifier("shared.bot.\(one.slug)")
          }
        }
      }
      .contentMargins(.horizontal, Space.page, for: .scrollContent)
      .scrollIndicators(.hidden)
      .padding(.horizontal, -Space.page)
      .onAppear { reader.scrollTo(bot) }
    }
    .sensoryFeedback(.selection, trigger: bot)
    .accessibilityElement(children: .contain).accessibilityLabel("Bot")
  }

  private func face(_ one: BotRecord, isPicked: Bool) -> some View {
    VStack(spacing: Space.s) {
      Avatar(BotFace(one), size: Size.Avatar.sheet)
      Text(verbatim: one.name).font(isPicked ? Letters.caption.semibold : Letters.caption)
        .foregroundStyle(isPicked ? Tint.ink : Tint.text2).lineLimit(1)
    }
    .padding(.horizontal, Space.ten).padding(.vertical, Space.m)
    .frame(minWidth: Size.tile * 2)
    .background {
      if isPicked { Color.clear.ground(.picked) }
    }
  }

  /// The space is always named. Where there is only one, there is nothing to choose.
  @ViewBuilder private func spaces(of picked: BotRecord) -> some View {
    if picked.spaces.count > 1 {
      WordMenu(id: "shared.space") {
        ForEach(picked.spaces, id: \.self) { one in
          Button(Words.space(one)) { space = one }
        }
      } words: {
        ChoiceWord("In \(space.map(Words.space) ?? "")")
      }
    } else if let space {
      Text("In \(Words.space(space))").font(Letters.act.medium).foregroundStyle(Tint.text2)
        .accessibilityIdentifier("shared.space")
    }
  }

  // MARK: What to know first

  @ViewBuilder private var doubts: some View {
    if desk.asks.contains(.photo) { line(Text(PhotoWarning.words), id: "shared.photo") }
    if let note = desk.note { line(Text(note), id: "shared.note") }
  }

  private func line(_ words: Text, id: String) -> some View {
    words.font(Letters.second).foregroundStyle(Tint.text2)
      .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(id)
  }
}
