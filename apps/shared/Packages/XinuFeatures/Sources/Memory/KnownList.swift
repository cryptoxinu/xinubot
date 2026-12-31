import Look
import SwiftUI
import XinuCards
import XinuProtocol

/// What the owner can do on the page of what is known.
enum KnownAct {
  case correct(KnownThing)
  case forget(KnownThing)
  case bringBack(KnownThing)
  /// With one bot alone, or with every bot of the space.
  case share(KnownThing, with: Slug?)
  case undoShare(KnownThing)
  case undo(KnownLine)
  case openThread(ThreadId)
  case purge(KnownThing)
  case openEarlier(EarlierTalk)
  /// All that came with these imports.
  case purgeEarlier([String])
  case openImport(BroughtOver)
  /// All that came of an earlier assistant.
  case takeBack(BroughtOver)
  case more
}

/// The things that are known, the newest first, then what other parts know, and where the searched words were said.
struct KnownList: View {
  let model: MemoryModel
  let bots: [BotFace]
  /// The bots that a thing of this space can be shared with.
  let sharing: [BotFace]
  let now: Date
  let isLive: Bool
  let canPurge: Bool
  @Binding var opened: String?
  let act: (KnownAct) async -> Void
  @State private var busy: Set<String> = []
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    LazyVStack(alignment: .leading, spacing: 0) {
      ForEach(model.things) { thing in
        KnownRow(
          thing: thing, words: KnownWords(thing, bots: bots, now: now),
          isOpen: opened == thing.ref, sharing: sharing, canPurge: canPurge,
          canUndoShare: model.changed[thing.ref] != nil,
          isIdle: isLive && !busy.contains(thing.ref)
        ) {
          withAnimation(Motion.unless(reduceMotion, Motion.settle)) {
            opened = opened == thing.ref ? nil : thing.ref
          }
        } act: {
          run($0, on: thing.ref)
        }
      }
      if model.next != nil {
        QuietAction(to: Text("Show more"), id: "memory.more") { run(.more, on: "more") }
          .disabled(!isLive || model.isReadingMore)
          .padding(.horizontal, Space.page).padding(.vertical, Space.s)
      }
      if !model.lines.isEmpty { GroupLabel("In your home") }
      ForEach(model.lines) { line in
        Abreast(alignment: .firstTextBaseline, spacing: Space.m) {
          VStack(alignment: .leading, spacing: Space.hair) {
            Text(verbatim: line.text).exactly().font(Letters.message).foregroundStyle(Tint.ink)
            Text(verbatim: "Since \(Words.when(Date(millis: line.at), now: now))")
              .font(Letters.small).foregroundStyle(Tint.text2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          QuietAction(.undo, id: "memory.line.undo") { run(.undo(line), on: line.id) }
            .disabled(!isLive || busy.contains(line.id))
        }
        .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
      }
      if !model.said.isEmpty { GroupLabel("Said in a chat") }
      ForEach(model.said) { round in
        Button {
          run(.openThread(round.threadId), on: round.ref)
        } label: {
          SaidRow(round: round, bots: bots, now: now)
        }
        .buttonStyle(RowStyle())
        .accessibilityIdentifier("memory.said")
      }
      earlier
      cameOver
    }
  }

  /// The list of an import can be opened from here also when its card in the chat is long gone.
  @ViewBuilder private var cameOver: some View {
    if !model.imports.isEmpty { GroupLabel("Brought over") }
    ForEach(model.imports) { one in
      VStack(alignment: .leading, spacing: Space.s) {
        Button {
          run(.openImport(one), on: one.id)
        } label: {
          VStack(alignment: .leading, spacing: Space.hair) {
            Text("Your earlier assistant").font(Letters.message).foregroundStyle(Tint.ink)
            Text(verbatim: "Since \(Words.when(Date(millis: one.at), now: now))")
              .font(Letters.small).foregroundStyle(Tint.text2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .buttonStyle(RowStyle())
        .accessibilityElement(children: .combine)
        .accessibilityHint("Opens the list of what came with it")
        .accessibilityIdentifier("memory.import")
        if canPurge {
          Text(ImportWords.takesBack).font(Letters.small).foregroundStyle(Tint.text2)
            .fixedSize(horizontal: false, vertical: true)
          WordButton(ImportWords.takeBack, .danger, id: "memory.import.take_back") {
            run(.takeBack(one), on: one.id)
          }
          .disabled(!isLive)
        }
      }
      .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    }
  }

  /// It is history, and stands below all that is known.
  @ViewBuilder private var earlier: some View {
    if !model.earlier.isEmpty || model.oldChats != nil { GroupLabel("Earlier conversations") }
    ForEach(model.earlier) { talk in
      Button {
        run(.openEarlier(talk), on: talk.ref)
      } label: {
        EarlierRow(talk: talk, now: now)
      }
      .buttonStyle(RowStyle())
      .accessibilityIdentifier("memory.earlier")
    }
    if let old = model.oldChats {
      VStack(alignment: .leading, spacing: Space.s) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: ImportWords.conversations(old.count, from: old.from, to: old.to))
            .font(Letters.message).foregroundStyle(Tint.ink)
          Text("From your earlier assistant. Search for words that were said in them.")
            .font(Letters.small).foregroundStyle(Tint.text2)
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .combine).accessibilityIdentifier("memory.old_chats")
        if canPurge {
          WordButton(
            "Remove the earlier conversations", .danger, id: "memory.old_chats.purge"
          ) {
            run(.purgeEarlier(old.imports), on: "old_chats")
          }
          .disabled(!isLive)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, Space.page).padding(.vertical, Space.ten)
    }
  }

  private func run(_ what: KnownAct, on ref: String) {
    guard busy.insert(ref).inserted else { return }
    Task {
      await act(what)
      busy.remove(ref)
    }
  }
}

/// One thing. A tap opens what can be done with it, in its place.
struct KnownRow: View {
  let thing: KnownThing
  let words: KnownWords
  let isOpen: Bool
  let sharing: [BotFace]
  let canPurge: Bool
  let canUndoShare: Bool
  let isIdle: Bool
  let open: () -> Void
  let act: (KnownAct) -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: Space.s) {
      Button(action: open) {
        VStack(alignment: .leading, spacing: Space.hair) {
          Text(verbatim: words.sentence).exactly().font(Letters.message)
            .foregroundStyle(thing.isForgotten || thing.isOver ? Tint.text2 : Tint.ink)
          Text(verbatim: words.line).exactly().font(Letters.small).foregroundStyle(Tint.text2)
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
      }
      .buttonStyle(RowStyle())
      .accessibilityElement(children: .combine)
      .accessibilityHint(isOpen ? "Closes it" : "Shows what you can do with it")
      .accessibilityIdentifier("memory.thing")
      if isOpen {
        acts.disabled(!isIdle)
      } else if thing.isForgotten {
        // A slip is put right without another tap.
        QuietAction(.bringBack, id: "memory.bring_back") { act(.bringBack(thing)) }
          .disabled(!isIdle)
      }
    }
    .padding(.horizontal, isOpen ? Space.m : Space.page).padding(.vertical, Space.ten)
    .background { if isOpen { Color.clear.ground(.marked) } }
    .padding(.horizontal, isOpen ? Space.s : 0)
    .accessibilityElement(children: .contain)
  }

  @ViewBuilder private var acts: some View {
    if thing.hasAudience, sharing.count > 1 {
      Sentence {
        Text("Known to")
        InlinePill(audience, id: "memory.audience") {
          Button("all bots here") { act(.share(thing, with: nil)) }
          ForEach(sharing, id: \.slug) { bot in
            Button("only \(bot.name)") { act(.share(thing, with: bot.slug)) }
          }
        }
        if canUndoShare {
          QuietAction(.undo, id: "memory.audience.undo") { act(.undoShare(thing)) }
        }
      }
      .font(Letters.second).foregroundStyle(Tint.ink)
    }
    Abreast(alignment: .center, spacing: Space.s) {
      if thing.isForgotten {
        QuietAction(.bringBack, id: "memory.bring_back") { act(.bringBack(thing)) }
      } else {
        if thing.canBeCorrected {
          Pill("Correct", symbol: "pencil", size: .small, id: "memory.correct") {
            act(.correct(thing))
          }
        }
        Pill("Forget", .pale, size: .small, id: "memory.forget") { act(.forget(thing)) }
      }
      Spacer(minLength: 0)
      if let thread = thing.threadId {
        WordButton("Where from", id: "memory.source") { act(.openThread(thread)) }
      }
    }
    if canPurge {
      WordButton("Delete for good", .danger, id: "memory.purge") { act(.purge(thing)) }
        .padding(.top, Space.xs)
    }
  }

  /// Read in the sentence "Known to …".
  private var audience: String {
    guard let some = thing.knownTo else { return "all bots here" }
    if some.isEmpty { return "no bot" }
    let names = some.map { slug in
      sharing.first { $0.slug == slug }?.name ?? Words.space(slug)
    }
    return names.count == 1 ? "only \(names[0])" : names.formatted(.list(type: .and))
  }
}

/// A piece of a conversation with an earlier assistant.
private struct EarlierRow: View {
  let talk: EarlierTalk
  let now: Date

  var body: some View {
    ListRow(
      Text(verbatim: talk.said.first?.text ?? "").exactly(),
      line: talk.said.dropFirst().first.map { Text(verbatim: $0.text).exactly() }
    ) {
      EmptyView()
    } end: {
      if let at = talk.said.first?.at {
        Text(verbatim: Words.when(Date(millis: at), now: now)).font(Letters.small)
      }
    }
    .lineLimit(2).multilineTextAlignment(.leading)
    .accessibilityElement(children: .combine)
  }
}

/// A place in a talk where the searched words were said.
private struct SaidRow: View {
  let round: SaidThere
  let bots: [BotFace]
  let now: Date

  var body: some View {
    let bot = bots.first { $0.slug == round.bot }
    ListRow(
      Text(verbatim: round.title.isEmpty ? "Untitled" : round.title).exactly(),
      line: Text(verbatim: round.text).exactly()
    ) {
      if let bot { Avatar(bot, size: Size.Avatar.list) }
    } end: {
      Text(verbatim: Words.when(Date(millis: round.at), now: now)).font(Letters.small)
    }
    .lineLimit(2).multilineTextAlignment(.leading)
    .accessibilityElement(children: .combine)
  }
}
