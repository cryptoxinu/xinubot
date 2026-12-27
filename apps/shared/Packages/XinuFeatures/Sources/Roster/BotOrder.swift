import Look
import SwiftUI
import UniformTypeIdentifiers
import XinuCards
import XinuCompat
import XinuProtocol
import XinuSync

extension Roster {
  /// Dropped on a pinned bot it takes the place of that one. Dropped among the others it is no longer pinned, for those
  /// have no order of the owner's: the latest talk is on top.
  mutating func place(_ bot: Slug, at target: Slug) {
    guard bot != target else { return }
    let place = pinned.firstIndex(of: target)
    pinned.removeAll { $0 == bot }
    if let place { pinned.insert(bot, at: min(place, pinned.count)) }
  }
}

extension RosterModel {
  /// The pinned ones as they stand in the sidebar.
  var pins: [Slug] { pinned.map(\.id) + others.filter(\.isPinned).map(\.id) }

  /// Whether anything would change.
  func canPlace(_ bot: Slug, at target: Slug) -> Bool {
    let pins = pins
    return bot != target && entry(bot) != nil && (pins.contains(bot) || pins.contains(target))
  }

  /// The pinned bot before this one, or after it.
  func neighbour(of bot: Slug, _ by: Int) -> Slug? {
    let pins = pins
    guard let now = pins.firstIndex(of: bot), pins.indices.contains(now + by) else { return nil }
    return pins[now + by]
  }

  func move(_ bot: Slug, _ by: Int) async {
    if let other = neighbour(of: bot, by) { await place(bot, at: other) }
  }
}

extension UTType {
  /// A bot of the sidebar on its way to another place there. No other app knows it, and it names nobody.
  static let draggedBot = UTType(exportedAs: "dev.example.xinubot.dragged-bot")
}

extension Desk {
  /// What a drag from the sidebar carries. Which bot it is stays in here.
  func drag(_ bot: Slug) -> NSItemProvider {
    dragged = bot
    let provider = NSItemProvider()
    provider.registerDataRepresentation(for: .draggedBot) { answer in
      answer(Data([1]), nil)
      return nil
    }
    return provider
  }

  /// Something was let go over a bot: another bot, or what goes along with the next message to it.
  func drop(_ dropped: [NSItemProvider], on bot: Slug) -> Bool {
    guard !isSigning, roster != nil else { return false }
    if dropped.contains(where: \.isBot) { return place(at: bot) }
    let files = dropped.filter(\.isFile).map { PickedItem($0) }
    let words = dropped.filter { !$0.isFile && $0.canLoadObject(ofClass: String.self) }
    guard !files.isEmpty || !words.isEmpty else { return false }
    Task {
      var read: [String] = []
      for one in words { if let words = await one.words() { read.append(words) } }
      await hand(files, words: read, to: bot)
    }
    return true
  }

  private func place(at target: Slug) -> Bool {
    defer { dragged = nil }
    guard let dragged, let roster, roster.canPlace(dragged, at: target) else { return false }
    Task { await roster.place(dragged, at: target) }
    return true
  }

  /// On the free place beside the pinned ones.
  func dropOnFreePlace() -> Bool {
    defer { dragged = nil }
    guard !isSigning, let dragged, let roster else { return false }
    Task { await roster.pin(dragged, true) }
    return true
  }

  /// Opens the talk that a click would open, and puts everything into its field. Nothing is sent.
  func hand(_ files: [PickedItem], words: [String], to bot: Slug) async {
    guard !isSigning, let roster, let entry = roster.entry(bot) else { return }
    do {
      let talk: ThreadId? = try await roster.talk(with: entry)
      guard let talk, !isSigning else { return }
      go(.thread(talk))
      let composer = ComposerState.of(talk, in: roster.workspace)
      await composer.take(files)
      for one in words { composer.quote(one) }
    } catch {
      stage?.problem = Words.problem(error)
    }
  }

  // MARK: From the keyboard

  public func pinOpenBot() {
    guard !isSigning, let roster, let entry = bot.flatMap({ roster.entry($0) }) else { return }
    Task { await roster.pin(entry.id, !entry.isPinned) }
  }

  public func moveOpenBot(_ by: Int) {
    guard !isSigning, let roster, let bot else { return }
    Task { await roster.move(bot, by) }
  }

  func reasonNotToMove(_ by: Int) -> LocalizedStringResource? {
    guard let roster, let bot else { return "Open a talk first" }
    guard roster.pins.contains(bot) else { return "Only pinned bots have an order" }
    guard roster.neighbour(of: bot, by) == nil else { return nil }
    return by < 0 ? "It is the first one" : "It is the last one"
  }
}

extension NSItemProvider {
  fileprivate var isBot: Bool { hasItemConformingToTypeIdentifier(UTType.draggedBot.identifier) }

  @MainActor fileprivate func words() async -> String? {
    await withCheckedContinuation { answer in
      _ = loadObject(ofClass: String.self) { words, _ in answer.resume(returning: words) }
    }
  }
}

/// A bot in the sidebar as something to drag, and as a place to drop on.
struct BotTarget: ViewModifier {
  let entry: RosterModel.Entry
  let model: RosterModel
  let desk: Desk
  /// Whether the list stands in the owner's order now. What was looked for, and the unread ones, do not.
  let isOrdered: Bool
  @State private var isOver = false

  func body(content: Content) -> some View {
    content
      .outlined(.field, isOver)
      .onDrag(isOrdered) { desk.drag(entry.id) }
      .onDrop(of: types, isTargeted: $isOver) { desk.drop($0, on: entry.id) }
      .accessibilityActions {
        if isOrdered, entry.isPinned {
          if model.neighbour(of: entry.id, -1) != nil { move("Move up", -1) }
          if model.neighbour(of: entry.id, 1) != nil { move("Move down", 1) }
        }
      }
  }

  private var types: [UTType] {
    let takesBot = desk.dragged.map { model.canPlace($0, at: entry.id) } ?? false
    return takesBot && isOrdered ? [.draggedBot, .item] : [.item]
  }

  private func move(_ title: LocalizedStringKey, _ by: Int) -> some View {
    Button(title) { Task { await model.move(entry.id, by) } }
  }
}

extension View {
  @ViewBuilder fileprivate func onDrag(
    _ isOn: Bool, _ provider: @escaping () -> NSItemProvider
  ) -> some View {
    if isOn { onDrag(provider) } else { self }
  }
}

/// Where a bot can be dropped to be pinned, while one is dragged and there is room.
struct PinPlace: View {
  let desk: Desk
  @State private var isOver = false

  var body: some View {
    Text("Pin here").font(Letters.second).foregroundStyle(Tint.text2)
      .frame(maxWidth: .infinity, minHeight: Size.Mac.row)
      .ground(.marked).outlined(.field, isOver)
      .onDrop(of: [.draggedBot], isTargeted: $isOver) { _ in desk.dropOnFreePlace() }
      .accessibilityIdentifier("roster.pin_here")
  }
}
