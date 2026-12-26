import Look
import SwiftUI
import XinuCards

/// What a bot was taught and what it picked up. Lane L89 fills it from the bot's files.
public struct Abilities: Sendable, Equatable {
  public struct Task: Sendable, Equatable, Identifiable {
    public let id: String
    public let emoji: String
    public let name: String
    public let line: String
    /// How often it was used, in a word or two.
    public let used: String
    public let note: Note

    public init(
      _ id: String, _ emoji: String, _ name: String, line: String, used: String, note: Note
    ) {
      self.id = id
      self.emoji = emoji
      self.name = name
      self.line = line
      self.used = used
      self.note = note
    }
  }

  /// The task in the owner's own words.
  public struct Note: Sendable, Equatable {
    public struct Version: Sendable, Equatable {
      public let time: String
      public let change: String

      public init(_ time: String, _ change: String) {
        self.time = time
        self.change = change
      }
    }

    public let origin: String
    public let opening: String
    public let steps: [NoteStep]
    /// The line that came last, with the day it came.
    public let added: (words: String, day: String)?
    public let earlier: [Version]

    public init(
      origin: String, opening: String, steps: [NoteStep] = [],
      added: (words: String, day: String)? = nil, earlier: [Version] = []
    ) {
      self.origin = origin
      self.opening = opening
      self.steps = steps
      self.added = added
      self.earlier = earlier
    }

    public static func == (a: Note, b: Note) -> Bool {
      a.origin == b.origin && a.opening == b.opening && a.steps == b.steps
        && a.added?.words == b.added?.words && a.added?.day == b.added?.day
        && a.earlier == b.earlier
    }
  }

  public let taught: [Task]
  public let pickedUp: [Task]

  public init(taught: [Task], pickedUp: [Task]) {
    self.taught = taught
    self.pickedUp = pickedUp
  }
}

/// What a bot can do, in the window of the Mac: the list, and beside it one task as a note.
public struct CanDoPlace: View {
  private let bot: BotFace
  private let abilities: Abilities
  private let act: ((Act) -> Void)?
  @State private var picked: String?
  @Environment(Desk.self) private var desk

  /// What the owner does with a task. Without a listener these buttons are off.
  public enum Act: Sendable, Equatable {
    case tell(String, task: String)
    case bringBack(Int, task: String)
    case forget(task: String)
  }

  public init(_ bot: BotFace, _ abilities: Abilities, act: ((Act) -> Void)? = nil) {
    self.bot = bot
    self.abilities = abilities
    self.act = act
    _picked = State(initialValue: (abilities.taught + abilities.pickedUp).first?.id)
  }

  public var body: some View {
    ListAndItem(desk: desk) {
      HeaderBar {
      } middle: {
        NamePill(bot, title: "What \(bot.name) can do", state: .idle, id: "can_do.title") {
          desk.back()
        }
      } trailing: {
        RoundButton("Close", "xmark", id: "can_do.close") { desk.back() }
      }
    } rows: {
      if !abilities.taught.isEmpty {
        GroupLabel("You taught it")
        ForEach(abilities.taught) { row($0) }
      }
      if !abilities.pickedUp.isEmpty {
        GroupLabel("It picked up")
        ForEach(abilities.pickedUp) { row($0) }
      }
    } item: {
      if let task = (abilities.taught + abilities.pickedUp).first(where: { $0.id == picked }) {
        TaskNotePage(bot: bot, task: task, act: act).id(task.id)
      }
    }
    .accessibilityIdentifier("can_do")
  }

  private func row(_ task: Abilities.Task) -> some View {
    PickRow(
      Text(verbatim: task.name), line: Text(verbatim: task.line), isPicked: task.id == picked,
      id: "can_do.\(task.id)"
    ) {
      picked = task.id
      desk.openItem()
    } picture: {
      SmallEmoji(task.emoji)
    } end: {
      Text(verbatim: task.used)
    }
  }
}

/// One task as a note. It changes by telling the bot, so there is no field to edit and nothing to save.
struct TaskNotePage: View {
  let bot: BotFace
  let task: Abilities.Task
  let act: ((CanDoPlace.Act) -> Void)?
  @State private var words = ""

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 0) {
        HStack(spacing: Space.card) {
          VStack(alignment: .leading, spacing: Space.hair) {
            Text(verbatim: task.name).font(Letters.item).tracking(Tracking.title)
              .accessibilityAddTraits(.isHeader)
            Text(verbatim: task.note.origin).font(Letters.row.weight(.regular))
              .foregroundStyle(Tint.text2)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          MoreMenu(id: "can_do.more") {
            Button("Forget", systemImage: "trash", role: .destructive) {
              act?(.forget(task: task.id))
            }
          }
          .disabled(act == nil)
        }
        NoteText(
          opening: task.note.opening, steps: task.note.steps, added: task.note.added
        )
        .frame(maxWidth: Size.Mac.note, alignment: .leading).padding(.top, Space.xl)
        if !task.note.earlier.isEmpty { earlier }
      }
      .foregroundStyle(Tint.ink)
      .itemPage()
    }
    .scrollBounceBehavior(.basedOnSize)
    .safeAreaBar(edge: .bottom, spacing: 0) {
      AskField(
        "Tell \(bot.name) what to change", text: $words, id: "can_do.tell"
      ) {
        act?(.tell(words, task: task.id))
        words = ""
      }
      .disabled(act == nil)
      .padding(.horizontal, Space.xxl).padding(.bottom, Corner.card)
    }
  }

  private var earlier: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text("Earlier").font(Letters.row.semibold).accessibilityAddTraits(.isHeader)
        .padding(.top, Space.composer)
      ForEach(Array(task.note.earlier.enumerated()), id: \.offset) { index, version in
        if index > 0 { Hairline() }
        HStack(spacing: Space.m) {
          Tile("clock", isSmall: true)
          Text(
            "\(version.time)\(Text(verbatim: " · \(version.change)").foregroundStyle(Tint.text2))"
          )
          .font(Letters.row.weight(.regular)).frame(maxWidth: .infinity, alignment: .leading)
          QuietAction(.bringBack, id: "can_do.back.\(index)") {
            act?(.bringBack(index, task: task.id))
          }
          .disabled(act == nil)
        }
        .padding(.vertical, Space.ten)
      }
    }
    .frame(maxWidth: Size.Mac.note, alignment: .leading)
  }
}
