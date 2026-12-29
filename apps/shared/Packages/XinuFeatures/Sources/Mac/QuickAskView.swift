import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

/// The quick question: whom and where, the words, and below them the answer.
public struct QuickAskView: View {
  private let quick: QuickAsk
  private let showMain: @MainActor () -> Void
  private let openTalk: @MainActor (ThreadId) -> Void
  private let hide: @MainActor () -> Void
  @State private var isUnderDrop = false
  @State private var picksFiles = false
  @Environment(\.saidHere) private var saidHere

  /// `openTalk` shows the talk in the main window. `hide` puts the panel away and keeps everything in it.
  public init(
    _ quick: QuickAsk, showMain: @escaping @MainActor () -> Void,
    openTalk: @escaping @MainActor (ThreadId) -> Void, hide: @escaping @MainActor () -> Void
  ) {
    (self.quick, self.showMain, self.openTalk, self.hide) = (quick, showMain, openTalk, hide)
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      aim
      if let choosing = quick.choosing { choices(choosing) }
      if let draft = quick.draft {
        QuickField(
          quick: quick, draft: draft, isUnderDrop: isUnderDrop, retry: { send(withoutOpening: $0) }
        )
        .modifier(PhotoWarningLayer(model: draft) { send($0) })
        .modifier(PinLayer(draft.composer.pin))
        .id(draft.id)
      }
      if let answer = quick.answer {
        Hairline()
        QuickAnswer(
          model: answer, roster: quick.roster, stage: quick.stage, showMain: showMain,
          openTalk: open
        )
        .modifier(PinLayer(answer.composer.pin))
        .id(answer.id)
      }
    }
    .padding(Space.l)
    .frame(width: Size.Mac.quick)
    .modifier(
      AwayFromMain(workspace: quick.workspace, stage: quick.stage, showMain: showMain)
    )
    .onDrop(of: [.item], isTargeted: $isUnderDrop) { dropped in
      let files = dropped.filter(\.isFile)
      guard !files.isEmpty, let composer = quick.composer else { return false }
      let items = files.map { PickedItem($0) }
      Task { await composer.take(items) }
      return true
    }
    .fileImporter(
      isPresented: $picksFiles, allowedContentTypes: [.item], allowsMultipleSelection: true
    ) { result in
      guard case .success(let urls) = result, let composer = quick.composer else { return }
      Task { await composer.take(urls.map(PickedItem.init(url:))) }
    }
    .onEscape { if quick.choosing == nil { hide() } else { stopChoosing() } }
    .accessibilityElement(children: .contain).accessibilityIdentifier("quick")
  }

  // MARK: Whom and where

  private var aim: some View {
    HStack(spacing: Space.s) {
      word(.bot, key: .bot) {
        if let bot = quick.bot {
          Avatar(bot.face, size: Size.Avatar.sentence).accessibilityHidden(true)
          Text(verbatim: bot.face.name)
        } else {
          Text("Choose a bot")
        }
      }
      Text("in").font(Letters.act).foregroundStyle(Tint.text2)
      word(.space, key: .space) {
        if let space = quick.space {
          Text(verbatim: Words.space(space))
        } else {
          Text("Choose a space")
        }
      }
      Spacer(minLength: 0)
      if quick.waiting > 0 {
        Pill(
          quick.waiting == 1 ? "1 more kept" : "\(quick.waiting) more kept", .pale, size: .small,
          id: "quick.kept"
        ) { Task { await quick.showKept() } }
        .keyboardShortcut(QuickKey.kept.key.shortcut)
      }
      Button("") { picksFiles = true }
        .keyboardShortcut(QuickKey.attach.key.shortcut)
        .buttonStyle(.plain).frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
    }
  }

  private func word(
    _ choice: QuickAsk.Choice, key: QuickKey, @ViewBuilder words: () -> some View
  ) -> some View {
    Button {
      if quick.choosing == choice { stopChoosing() } else { quick.choosing = choice }
    } label: {
      HStack(spacing: Space.tight) {
        words()
        Image(systemName: "chevron.down").font(Letters.chevron).accessibilityHidden(true)
      }
      .font(Letters.act.medium).foregroundStyle(Tint.ink)
      .padding(.horizontal, Space.s).frame(minHeight: Size.pillSmall)
    }
    .buttonStyle(HoverStyle(.row, isOpen: quick.choosing == choice))
    .keyboardShortcut(key.key.shortcut).help(Text(key.title))
    .accessibilityIdentifier("quick.\(key.rawValue)")
  }

  private func stopChoosing() {
    quick.choosing = nil
    quick.write()
  }

  @ViewBuilder private func choices(_ choice: QuickAsk.Choice) -> some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.s) {
        switch choice {
        case .bot:
          let bots = quick.roster.pinned + quick.roster.others
          ForEach(Array(bots.enumerated()), id: \.element.id) { index, entry in
            pick(index, entry.face.name, id: "quick.bot.\(entry.id)") {
              quick.choose(bot: entry.id)
            }
          }
        case .space:
          let spaces = quick.bot?.bot.spaces ?? []
          ForEach(Array(spaces.enumerated()), id: \.element) { index, space in
            pick(index, Words.space(space), id: "quick.space.\(space)") {
              quick.choose(space: space)
            }
          }
        }
      }
    }
    .scrollIndicators(.hidden).scrollClipDisabled()
  }

  /// The first nine have a number to press.
  private func pick(
    _ index: Int, _ name: String, id: String, act: @escaping () -> Void
  ) -> some View {
    let key = index < MacCommand.mostBots ? MacCommand.bot(index) : nil
    return Pill(.pale, size: .small, id: id, action: act) {
      HStack(spacing: Space.tight) {
        Text(verbatim: name).exactly()
        if let key { KeyWords(key.words) }
      }
    }
    .keyboardShortcut(key?.shortcut)
    .accessibilityLabel(Text(verbatim: name))
  }

  // MARK: Acting

  private func send(_ warning: PhotoWarning? = nil, withoutOpening: Bool = false) {
    Task {
      if let words = await quick.send(confirming: warning, withoutOpening: withoutOpening) {
        saidHere?(words)
      }
    }
  }

  private func open(_ talk: ThreadId) {
    quick.leaveAnswer()
    hide()
    openTalk(talk)
  }
}

/// The words and the files.
private struct QuickField: View {
  let quick: QuickAsk
  let draft: ThreadModel
  let isUnderDrop: Bool
  let retry: (Bool) -> Void
  private func send() { retry(false) }

  var body: some View {
    @Bindable var composer = draft.composer
    VStack(alignment: .leading, spacing: Space.s) {
      if let problem = composer.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("quick.problem")
      }
      if composer.wasNotOpened { NotOpenedLine(composer: composer, send: retry) }
      if composer.lost > 0 {
        Composer.lost(composer.lost).font(Letters.small).foregroundStyle(Tint.text2)
      }
      if let leftOut = composer.leftOut {
        Text(leftOut).font(Letters.small).foregroundStyle(Tint.text2)
      }
      if let place = composer.placeNote {
        Text(place).font(Letters.small).foregroundStyle(Tint.text2)
      }
      HStack(alignment: .bottom, spacing: Space.s) {
        AddMenu(composer: composer)
        VStack(alignment: .leading, spacing: Space.s) {
          if !composer.attachments.isEmpty || !composer.readings.isEmpty {
            AttachmentRow(composer: composer)
          }
          HStack(alignment: .bottom, spacing: Space.xs) {
            EntryView(
              text: $composer.text, label: label, maxLines: Size.fieldLines, focus: quick.calls,
              onChange: composer.edited, onSubmit: send, onFiles: take
            )
            .overlay(alignment: .topLeading) {
              if composer.text.isEmpty {
                Text(verbatim: label).exactly().font(Letters.entry).foregroundStyle(Tint.text2)
                  .allowsHitTesting(false).accessibilityHidden(true)
              }
            }
            .padding(.vertical, Space.s)
            .frame(minHeight: Size.field)
            Button(action: send) {
              ComposerButton(.send, isReady: composer.canSend && !quick.isSending)
                .accessibilityLabel("Send")
            }
            .buttonStyle(.plain).disabled(!composer.canSend || quick.isSending)
            .accessibilityIdentifier("quick.send")
            .padding(.bottom, (Size.field - Size.fieldButton) / 2)
          }
        }
        .padding(.leading, Space.card).padding(.trailing, Space.xs)
        .floating(.field).outlined(.field, isUnderDrop)
      }
    }
  }

  private var label: String {
    quick.bot.map { String(localized: "Ask \($0.face.name)") } ?? String(localized: "Ask")
  }

  private func take(_ files: [NSItemProvider]) {
    let items = files.map { PickedItem($0) }
    Task { await draft.composer.take(items) }
  }
}

/// The talk that the question became, from its first answer on.
private struct QuickAnswer: View {
  let model: ThreadModel
  let roster: RosterModel
  let stage: Stage
  let showMain: @MainActor () -> Void
  let openTalk: (ThreadId) -> Void

  var body: some View {
    let bot = roster.face(of: model.id)
    let live = model.workspace.live.byThread[model.id]
    VStack(alignment: .leading, spacing: Space.s) {
      ScrollView {
        VStack(alignment: .leading, spacing: Space.turn) {
          ForEach(model.items) { row($0, bot) }
          if let live, !model.stored.contains(live.id) { LiveWords(live: live, bot: bot) }
          if model.isRunning, live == nil, let run = model.content.run {
            WorkingLine(bot: bot, run: run)
          }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .defaultScrollAnchor(.bottom)
      .frame(maxHeight: Size.Mac.quickAnswer).fixedSize(horizontal: false, vertical: true)
      HStack(spacing: Space.m) {
        if model.offersStop {
          Pill("Stop", .pale, size: .small, id: "quick.stop") { Task { await model.stop() } }
            .disabled(model.isStopping).keyboardShortcut(".", modifiers: .command)
        }
        Spacer(minLength: 0)
        Pill("Open in window", .pale, size: .small, id: "quick.window") { openTalk(model.id) }
          .keyboardShortcut(QuickKey.window.key.shortcut)
      }
    }
    .task { await model.followContent() }
    .task(id: model.content.lastSeq) {
      // It was read here. The other devices need not say that it is new.
      try? await Task.sleep(for: .seconds(1))
      if !Task.isCancelled, !model.isRunning { await model.readToTheEnd() }
    }
    .staysOpen(model.workspace, while: model.isAnswering)
    .accessibilityElement(children: .contain).accessibilityIdentifier("quick.answer")
  }

  @ViewBuilder private func row(_ item: TimelineItem, _ bot: BotFace) -> some View {
    switch item.row {
    case .message(let message):
      MessageView(message: message, bot: bot, stage: stage, quote: { _ in })
    case .waiting(let item):
      WaitingMessage(
        item: item, stage: stage, outbox: model.workspace.outbox,
        isLive: model.workspace.link.isLive, shares: model.workspace.shares,
        open: { Task { await model.composer.openAgain() } },
        takeBack: {
          Task {
            await model.composer.takeBack(item)
            openTalk(model.id)
          }
        })
    case .card(let card): self.card(card, bot)
    case .pictures(let cards):
      TalkSide(isOwner: false) {
        PictureStrip(
          files: cards.compactMap {
            if case .file(let file) = $0.body { ShownFile(file) } else { nil }
          }, stage: stage)
      }
    case .work(let work): LongWorkRow(work: work, model: model)
    case .ended(let run): EventLine(Text(WorkingLine.ending(run)))
    default: EmptyView()
    }
  }

  /// What asks for a signature is one row that leads to the window.
  @ViewBuilder private func card(_ card: CardRecord, _ bot: BotFace) -> some View {
    let status = model.status(of: card, now: model.workspace.now())
    if QuickAsk.isForWindow(card, stage.catalog.actions(card, status)) {
      Button {
        openTalk(model.id)
      } label: {
        ListRow(Text(verbatim: NeedWords.whole(card)), line: Text("Answer it in the window")) {
          Tile("macwindow")
        } end: {
        }
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine).accessibilityIdentifier("quick.approval")
    } else {
      TalkSide(isOwner: false, isCard: true) {
        CardFrame(
          card: card, status: status, bot: bot, stage: stage,
          labels: model.content.thread?.labels, thisDevice: model.workspace.deviceId)
      }
    }
  }
}

extension QuickAsk {
  /// An approval, whatever it offers at the moment, and every other open card with an act that is signed.
  static func isForWindow(_ card: CardRecord, _ actions: [CardAction]) -> Bool {
    card.state == .open
      && (card.kind == CardKind.approval.rawValue || actions.contains { !$0.isUnsigned })
  }
}
