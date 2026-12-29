import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSpeech
import XinuSync

/// Where the owner writes. The field, the files that go with it, and one button that sends or stops.
struct Composer: View {
  let model: ThreadModel
  @Bindable var composer: ComposerState
  let botName: String
  /// All bots, for whoever is called into the talk with @.
  let bots: [BotRecord]
  /// Files that fell onto the talk.
  @Binding var dropped: [URL]
  /// How much of the screen the system keeps at the bottom: the home bar, or the keyboard. The screen measures it: from
  /// here it would depend on the very gap that is made of it.
  let kept: CGFloat
  let openThread: (ThreadId) -> Void
  let didSend: () -> Void
  @State private var sent = 0
  @State private var isUnderDrop = false
  @State private var isLongRun = false
  @State private var returns = 0
  @Environment(\.dynamicTypeSize) private var textSize
  @Environment(Desk.self) private var desk: Desk?
  @Environment(\.ownFind) private var ownFind
  @Environment(\.saidHere) private var saidHere
  @Environment(\.voice) private var voice

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if let other = composer.other { offer(other) }
      if isLongRun, !composer.isLocked, model.offersNewThreadFrom != nil {
        newThread.fixedSize(horizontal: false, vertical: true)
      }
      let help = mentions
      if case .choices(let choices) = help {
        callable(choices)
      } else {
        if model.canStop { beside }
        if help == .copied {
          note(mentionNote, id: "composer.mentions.copied")
            .fixedSize(horizontal: false, vertical: true)
        }
      }
      if !composer.isLocked, let talk = model.content.thread,
        let query = Mentions.fileQuery(composer.typed)
      {
        FileMentions(workspace: model.workspace, thread: model.id, space: talk.space, query: query)
        { file in
          guard Mentions.fileQuery(composer.typed) == query,
            model.content.thread?.space == talk.space
          else { return }
          composer.text = String(composer.text.dropLast(query.count + 1))
          take([file.item(in: talk.space, workspace: model.workspace)])
        }.id([model.id, talk.space, query])
      }
      if let about = composer.about { subject(about) }
      if let problem = composer.problem {
        Text(problem).font(Letters.small).foregroundStyle(Tint.danger)
          .accessibilityIdentifier("composer.problem")
      }
      if composer.wasNotOpened {
        NotOpenedLine(model: model) { submit(newThread: false, withoutOpening: $0) }
      }
      if composer.lost > 0 { note(Self.lost(composer.lost), id: "composer.lost") }
      if let leftOut = composer.leftOut { note(Text(leftOut), id: "composer.left_out") }
      if let place = composer.placeNote {
        note(Text(place), id: "composer.place")
      } else if composer.attachments.indices.contains(where: composer.goesWithNotes) {
        note(Text(AttachmentTile.withNotes), id: "composer.notes")
      }
      if let late = composer.readings.first(where: { $0.state == .late }) {
        note(Self.late(isPhoto: late.isPhoto), id: "composer.late_note")
      }
      if let voice { TalkLine(voice: voice) }
      GlassEffectContainer(spacing: Space.s) {
        HStack(alignment: .bottom, spacing: Space.s) {
          if live == nil { AddMenu(composer: composer, lock: lock) }
          VStack(alignment: .leading, spacing: Space.s) {
            if composer.isLocked {
              LockedEntry(returns: returns) { secret in
                try await composer.say(secret: secret)
                sent += 1
                didSend()
              } close: {
                composer.isLocked = false
              }
            }
            if let live { LiveBar(live: live) } else { field }
          }
        }
      }
    }
    .onEscape(while: live != nil || voice?.talk.canTakeBack == true) {
      if let live { live.end() } else { voice?.talk.cancel() }
    }
    .padding(.horizontal, Compat.isPhone ? Space.composer : Space.xl)
    .padding(.top, Space.s)
    .padding(.bottom, gap)
    .frame(maxWidth: Size.column + 2 * Space.xl)
    .frame(maxWidth: .infinity)
    .onDrop(of: [.item], isTargeted: $isUnderDrop) { dropped in
      let files = dropped.filter(\.isFile)
      take(files)
      return !files.isEmpty
    }
    .sensoryFeedback(.impact(weight: .light), trigger: sent)
    .onChange(of: voice?.sends) { old, _ in
      guard old != nil else { return }
      sent += 1
      didSend()
    }
    // The words were sent or taken away by hand.
    .onChange(of: composer.holdsSend) { _, holds in if !holds { voice?.talk.reviewed() } }
    .modifier(
      PhotoWarningLayer(model: model) { warning in
        submit(newThread: warning.newThread, confirming: warning)
      }
    )
    .task(id: model.offersNewThreadFrom) {
      isLongRun = false
      guard let from = model.offersNewThreadFrom else { return }
      let left = max(from.timeIntervalSinceNow, 0)
      // A wait that was given up says nothing: the next one may already have said it.
      guard (try? await Task.sleep(for: .seconds(left))) != nil else { return }
      isLongRun = true
    }
    .onChange(of: dropped) { _, urls in
      guard !urls.isEmpty else { return }
      dropped = []
      take(urls.map { PickedItem(url: $0) })
    }
  }

  /// The bar stands as far from the lower edge as from the sides, so it reaches into the part of the home bar. Over
  /// the keyboard it stands close.
  private var gap: CGFloat {
    guard Compat.isPhone else { return Space.l }
    return kept > Size.keyboard ? Space.s : Space.composer - kept
  }

  // MARK: Parts

  /// Who may be meant by the @ that is being written.
  private var mentions: Mentions.Help {
    guard let talk = model.content.thread else { return .none }
    return Mentions.help(for: composer.typed, among: bots, besides: talk.bot, in: talk.space)
  }

  private var mentionNote: Text {
    if model.canStop {
      return composer.isBeside
        ? Text(
          "Only \(botName) will answer beside the work. To call another bot, remove pasted or quoted text."
        )
        : Text("This goes to the running job. To call another bot, remove pasted or quoted text.")
    }
    return Text("This goes to \(botName). To call another bot, remove pasted or quoted text.")
  }

  private func callable(_ called: [BotRecord]) -> some View {
    ScrollView(.horizontal) {
      HStack(spacing: Space.m) {
        ForEach(called, id: \.slug) { bot in
          let label = Mentions.label(for: bot, among: bots)
          Pill(.pale, size: .small, id: "composer.call.\(bot.slug)") {
            guard case .choices(let current) = mentions, current.contains(bot) else { return }
            composer.text = Mentions.completed(composer.text, with: bot, among: bots)
          } words: {
            HStack(spacing: Space.xs) {
              Avatar(BotFace(bot), size: Size.Avatar.inline).accessibilityHidden(true)
              Text(verbatim: label).exactly()
            }
          }
          .accessibilityLabel(Text("Call \(label) into this talk"))
        }
      }
    }
    .scrollIndicators(.hidden).scrollClipDisabled().overWords()
  }

  /// A message during a job changes the job, unless the owner says that it is a question beside it.
  private var beside: some View {
    Pill(
      "Ask beside the work", symbol: composer.isBeside ? "checkmark" : "arrow.triangle.branch",
      .pale, size: .small, id: "composer.beside"
    ) { composer.isBeside.toggle() }
    .overWords()
    .accessibilityAddTraits(composer.isBeside ? .isSelected : [])
    .accessibilityHint(Text("The work goes on and does not read your question"))
  }

  private var asks: String {
    composer.isBeside
      ? String(localized: "Ask beside the work") : String(localized: "Ask \(botName)")
  }

  /// Something about the files that the owner should know before Send.
  private func note(_ words: Text, id: String) -> some View {
    words.font(Letters.small).foregroundStyle(Tint.text2).accessibilityIdentifier(id)
  }

  static func lost(_ count: Int) -> Text {
    count == 1
      ? Text("1 file was not added. Pick it again.")
      : Text("\(count) files were not added. Pick them again.")
  }

  private static func late(isPhoto: Bool) -> Text {
    isPhoto
      ? Text("A photo is not here yet. It may still be in iCloud. You can send without it.")
      : Text("A file is not here yet. You can send without it.")
  }

  private var field: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      if !composer.attachments.isEmpty || !composer.readings.isEmpty {
        AttachmentRow(composer: composer)
      }
      HStack(alignment: .bottom, spacing: Space.xs) {
        EntryView(
          text: $composer.text, label: asks,
          maxLines: Size.fieldLines, focus: desk?.writes ?? ownFind?.ends, calls: model.calls,
          onChange: edited, onSubmit: send, onFiles: take
        )
        .overlay(alignment: .topLeading) {
          if composer.text.isEmpty {
            Text(verbatim: asks).exactly().font(Letters.entry).foregroundStyle(Tint.text2)
              .allowsHitTesting(false).accessibilityHidden(true).nameLines()
          }
        }
        .padding(.vertical, Compat.isPhone ? Space.ten : Space.s)
        .frame(minHeight: textSize.isAccessibilitySize ? Size.fieldLargest : Size.field)
        .background { if let desk { ClickArea { desk.write() }.padding(.leading, -Space.card) } }
        actions
      }
    }
    .padding(.leading, Compat.isPhone ? Corner.menu : Space.card)
    .padding(.trailing, rim)
    .floating(.field)
    .outlined(.field, isUnderDrop)
  }

  /// Between the round buttons and the edge of the field.
  private var rim: CGFloat {
    textSize.isAccessibilitySize
      ? (Size.fieldLargest - Size.fieldButtonLargest) / 2 : (Size.field - Size.fieldButton) / 2
  }

  /// While a run goes on there is a way to end it: alone, or beside Send as soon as there is something to send. It is
  /// called after what it ends, by the same words as on the row of the job and on its card.
  private var actions: some View {
    // The circles are smaller than what a finger hits, and that must not touch either.
    HStack(spacing: Space.m + 2 * rim) {
      // While it listens there is one button, which stays where the finger is.
      if model.offersStop, !isHearing {
        let word: LocalizedStringKey = model.endsJob ? "End the job" : "Stop"
        button(.stop, word, id: "composer.stop", isReady: !model.isStopping) {
          Task { await model.stop() }
        }
        .keyboardShortcut(".", modifiers: .command).help(word)
      }
      if let voice,
        isHearing
          || !composer.isLocked
            && (!composer.holdsSend || composer.isSpoken && !isCrowded)
      {
        TalkButton(talk: voice.talk)
        if voice.live != nil, !isHearing, !composer.holdsSend, !isCrowded {
          LiveButton(voice: voice)
        }
      }
      // Under the lock the words go together with what is secret, by the button up there.
      if !composer.isLocked, voice == nil ? model.offersSend : composer.holdsSend && !isHearing {
        button(.send, "Send", id: "composer.send", isReady: composer.canSend, act: send)
      }
    }
    .padding(.bottom, rim)
  }

  private var isHearing: Bool { voice?.talk.state.isHearing == true }
  /// The live talk that goes on now.
  private var live: LiveTalk? { voice?.live.flatMap { $0.isOn ? $0 : nil } }

  /// With the largest letters three buttons leave no room for a word. Stop and Send are then worth more than going on by
  /// voice.
  private var isCrowded: Bool { textSize.isAccessibilitySize && model.offersStop }

  private func button(
    _ kind: ComposerButton.Act, _ name: LocalizedStringKey, id: String, isReady: Bool = true,
    act: @escaping () -> Void
  ) -> some View {
    Button(action: act) { ComposerButton(kind, isReady: isReady).accessibilityLabel(name) }
      .buttonStyle(.plain)
      .disabled(!isReady)
      .accessibilityIdentifier(id)
  }

  private var newThread: some View {
    Button {
      submit(newThread: true)
    } label: {
      Banner(Text("Ask in a new thread"), symbol: "plus.bubble").contentShape(.capsule)
    }
    .buttonStyle(RowStyle())
    .frame(maxWidth: .infinity)
    .accessibilityIdentifier("composer.new_thread")
  }

  /// The task that the next words change, with a way out.
  private func subject(_ title: String) -> some View {
    HStack(spacing: Space.xs) {
      Text(TaskWords.changes(title)).font(Letters.second.medium).foregroundStyle(Tint.ink)
        .lineLimit(1)
        .accessibilityIdentifier("composer.about")
      Button("Leave it as it is", systemImage: "xmark.circle.fill") { composer.dropAbout() }
        .labelStyle(.iconOnly).buttonStyle(.plain).foregroundStyle(Tint.text2)
        .frame(minWidth: Size.target, minHeight: Size.target)
        .accessibilityIdentifier("composer.about.drop")
    }
    .padding(.leading, Space.m).padding(.trailing, Space.xs)
    .floating(.pill)
  }

  private func offer(_ other: UnsentText) -> some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Text("You also wrote this on another device").font(Letters.small).foregroundStyle(Tint.text2)
      Text(Composition.offered(other)).font(Letters.second).lineLimit(3)
      HStack(spacing: Space.s) {
        WordButton("Use this", .ink, id: "composer.other.use") { composer.settle(useOther: true) }
        WordButton("Keep mine", id: "composer.other.keep") {
          composer.settle(useOther: false)
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(Space.m)
    .ground(.card)
  }

  // MARK: Acting

  private func edited(_ change: TextChange) {
    composer.edited(change)
    // Whoever changes the words by hand also sends them by hand.
    voice?.talk.reviewed()
  }

  private func lock() {
    composer.isLocked = true
    // A turn by voice that was about to go by itself waits for the owner. One that goes on puts its words into the field.
    if voice?.talk.isLeaving == true { voice?.talk.keepHere() }
  }

  private func send() {
    // Whoever is still speaking ends that first, and sees the words before they go.
    if isHearing {
      voice?.talk.finish()
      return
    }
    guard !composer.isLocked else {
      returns += 1
      return
    }
    guard composer.canSend, composer.retriesInNewThread || voice?.take(typed: composer) != true
    else { return }
    submit(newThread: false)
  }

  private func submit(
    newThread: Bool, confirming warning: PhotoWarning? = nil, withoutOpening: Bool = false
  ) {
    if isHearing { voice?.talk.finish() }
    let edits = composer.edits
    Task {
      guard edits == composer.edits else { return }
      let words = composer.text
      guard
        let destination = await model.submit(
          newThread: newThread, confirming: warning, withoutOpening: withoutOpening)
      else { return }
      if destination != model.id {
        openThread(destination)
      } else {
        sent += 1
        didSend()
        saidHere?(words)
      }
    }
  }

  /// Pasted or dropped.
  private func take(_ providers: [NSItemProvider]) { take(providers.map { PickedItem($0) }) }

  private func take(_ items: [PickedItem]) {
    guard !items.isEmpty else { return }
    Task { await composer.take(items) }
  }
}
