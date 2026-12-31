import Look
import Observation
import SwiftUI
import XinuProtocol

/// What stands on the device while a view is open: what the owner chose in its controls, which tab is up and which
/// point of a chart is read. A bot's data is never changed here; only how much of it is seen, and in which order.
@MainActor @Observable
public final class KitModel {
  /// As it was sent.
  private var sent: KitView
  /// With every value worked out for what stands in the controls now.
  public private(set) var view: KitView
  /// What a finger moved. Nothing in it: all stands as it was sent. Only the controls read this; every other part reads
  /// `ruling`, so that a letter in a field draws nothing but the field.
  public private(set) var state: KitState
  /// What stands in every control that some rule of the view names.
  private(set) var ruling: KitState = [:]
  /// The one act on black.
  private(set) var main: Main?
  public var freshness = KitFreshness.fresh
  /// Rows whose tick still waits in the outbox.
  public var waiting: Set<RowId> = []
  /// One line about the bot's last change, as long as it can be undone.
  public var changed: String?
  /// One line about the last tap, where nothing came of it.
  public var said: String?
  /// The point of a chart under the finger.
  var reading: [BlockId: Int] = [:]
  /// Entries that were there already and that the owner opened to change.
  private(set) var openForms: Set<BlockId> = []
  private var shuffles = 0
  private var unnamed: Set<BlockId> = []
  /// The owner's date, "2027-03-11". Until a screen says it, days stand as the host counted them.
  private var today: String?
  /// A card that the engine writes itself, such as the progress of its work. It may ask for the owner on black.
  private let isOfEngine: Bool

  struct Main: Equatable {
    let action: ViewActionId
    /// Where the act stands in a row that waits for the owner.
    var row: RowId?
  }

  /// `ofEngine` is for cards of the engine's own. Nothing in a view that a bot sent can ask for it.
  public init(_ view: KitView, state: KitState = [:], ofEngine: Bool = false) {
    let sound = view.sound
    sent = sound
    self.view = sound
    self.state = Self.localState(sound, state)
    isOfEngine = ofEngine
    unnamed = Rules.unnamed(sound)
    work()
  }

  /// A newer revision of the same view. What the owner chose stays where the control is still there.
  public func take(_ view: KitView) {
    sent = view.sound
    unnamed = Rules.unnamed(sent)
    state = Self.localState(sent, state)
    reading = [:]
    work()
  }

  func move(to state: KitState) {
    guard state != self.state else { return }
    self.state = state
    if named(state) != named { work() }
  }

  /// Days until a date are counted anew on each day that a view is looked at.
  func look(on today: String) {
    guard today != self.today else { return }
    self.today = today
    if sent.countsDays { work() }
  }

  func set(_ control: BlockId, to value: JSONValue) {
    move(to: state.merging([control: Rules.held(view, control, value)]) { $1 })
  }

  /// A day of a strip is chosen for every strip and every day of the view.
  func choose(_ day: String) {
    let calendars = sent.blocks.compactMap { block -> BlockId? in
      if case .calendar(let calendar) = block, calendar.kind != .month { calendar.id } else { nil }
    }
    move(
      to: calendars.reduce(into: state) { $0[Rules.key($1, .day)] = .string(day) })
  }

  /// What a tap of the class `local` changes. `open` and `copy` are not for here.
  func apply(_ local: LocalOp) {
    if local.op == .shuffle { shuffles += 1 }
    if local.op == .reset, case .section(let form) = sent.block(local.block) { edit(form.id) }
    if local.op == .show, case .calendar = sent.block(local.block), case .text(let day) = local.to {
      return choose(day)
    }
    move(
      to: Rules.tapped(sent, state: state, op: local, seed: shuffles + sent.rev * 1000))
  }

  /// The entry of a form has gone out, so its fields are free for the next one. One that was typed in since then stays.
  public func entered(_ act: KitAct) {
    let now = standing
    let sent = view.blocks.flatMap { block -> [BlockId] in
      guard case .section(let form) = block else { return [] }
      let isIts = blocks(form.blocks).contains { part in
        if case .button(let button) = part { button.action == act.action } else { false }
      }
      return isIts ? form.blocks : []
    }
    move(to: state.filter { !sent.contains($0.key) || now[$0.key] != act.values[$0.key] })
  }

  /// Opens the fields of an entry that is there already.
  func edit(_ form: BlockId) { openForms.insert(form) }

  /// Where the things of a board, a plan or a tree stand after a finger has moved them.
  func arrange(_ block: BlockId, as order: [String]) {
    move(to: state.merging([Rules.key(block, .order): .array(order.map { .string($0) })]) { $1 })
  }

  /// All of it as the bot had it.
  func putBack(_ block: BlockId) {
    var state = state
    state[Rules.key(block, .order)] = nil
    move(to: state)
  }

  /// Whether a thing of a board, a plan or a tree stands somewhere else than the bot put it.
  var isRearranged: Bool { Rules.arranged(sent, state).blocks != sent.blocks }

  /// Whether the kit offers the way back. Where the view has an act for it, that one is enough.
  func canPutBack(_ block: BlockId) -> Bool {
    guard state[Rules.key(block, .order)] != nil else { return false }
    return !(view.actions ?? []).contains {
      $0.does.onDevice?.op == .reset && $0.does.onDevice?.block == block
    }
  }

  /// Which tab is up.
  func openTab(_ tabs: TabsBlock) -> Int {
    guard let open = ruling[tabs.id] else { return 0 }
    return tabs.tabs.firstIndex { Rules.same(open, .string($0.id ?? $0.title)) } ?? 0
  }

  /// The part of the state that anything but the controls themselves looks at.
  private func named(_ state: KitState) -> KitState {
    state.filter { !unnamed.contains($0.key) }
  }
  private var named: KitState = [:]

  private func work() {
    named = named(state)
    var view = sent
    view.blocks = view.blocks.map { block in
      guard case .calendar(var calendar) = block,
        let day = named[Rules.key(calendar.id, .day)]?.text
      else { return block }
      calendar.day = day
      return .calendar(calendar)
    }
    // Parts without a drawing become words last, as other parts may count their rows.
    self.view = Rules.derive(view, state: named, today: today).view.inPlainWords
    ruling = self.view.standing(named)
    main = findMain()
  }

  /// At most one act of the whole view stands on black, in a row or at the foot. A bot says which by its role, and it
  /// has to stand in one place; one that stands in many rows is no main act.
  private func findMain() -> Main? {
    if isOfEngine {
      return view.blocks.lazy.compactMap { block -> Main? in
        guard case .list(let list) = block else { return nil }
        return list.rows.lazy.filter { $0.state == .need }
          .compactMap { row in row.action.map { Main(action: $0, row: row.id) } }.first
      }.first
    }
    let all = view.blocks.flatMap(\.acts)
    let standing = view.blocks.filter(stands).flatMap(\.acts)
    let action = (view.actions ?? []).first { action in
      action.role == .main
        && (!all.contains(action.id) || standing.count { $0 == action.id } == 1)
    }
    return action.map { Main(action: $0.id) }
  }

  func isMain(_ action: Action, row: RowId?) -> Bool {
    main.map { $0.action == action.id && ($0.row == nil || $0.row == row) } ?? false
  }

  /// What stands in every control, moved or not.
  var standing: KitState { Rules.fitting(view, view.standing(state)) }

  /// Whether a block is there at all, by what stands in the controls.
  func stands(_ block: Block) -> Bool {
    guard let when = block.when else { return true }
    return Rules.matches(ruling, when, ruling)
  }

  func blocks(_ ids: [BlockId]) -> [Block] {
    ids.compactMap(view.block).filter(stands)
  }

  func action(_ id: ViewActionId?) -> Action? {
    id.flatMap { id in view.actions?.first { $0.id == id } }
  }
}

/// Where a view stands. The kit alone reads it, to pick the form of every part.
enum KitForm: Sendable { case card, page, panel }

extension EnvironmentValues {
  @Entry var kitForm = KitForm.page
  /// Set in pictures and tests. Otherwise it is the time of the device.
  @Entry var kitNow: Date?
  /// For pictures: what scrolls stands still and what the system draws is drawn here.
  @Entry var kitIsPicture = false
  /// Whether this block leads the view.
  @Entry var kitLeads = false
  /// Beside another part, where the width is not all its own.
  @Entry var kitBeside = false
  /// Whether this block stands under a heading of its own.
  @Entry var kitIsGrouped = false
  @Entry var kitTap = KitTap(nil) { _ in }
}

/// What leaves a view goes out through this one place. The package itself has no network code.
struct KitTap: Sendable, Equatable {
  private let model: KitModel?
  private let act: @MainActor @Sendable (KitOutgoing) -> Void

  init(_ model: KitModel?, _ act: @escaping @MainActor @Sendable (KitOutgoing) -> Void) {
    self.model = model
    self.act = act
  }

  /// The same view sends to the same place, so that nothing is drawn again for a new closure.
  static func == (one: KitTap, other: KitTap) -> Bool { one.model === other.model }

  @MainActor func callAsFunction(_ action: Action, row: RowId? = nil) {
    model?.tap(action, row: row, act)
  }

  @MainActor func undo() { act(.undo) }
  @MainActor func retry() { if let model { act(.retry(model.view.id)) } }
  @MainActor func show(_ picture: Sha256) { act(.picture(picture)) }

  /// Opens the whole view, at a part where one is named.
  @MainActor func open(_ block: BlockId? = nil) { act(.open(block)) }
}

/// Gives a block the time and the language it is drawn in.
struct WithClock<Content: View>: View {
  @ViewBuilder let content: (Clock) -> Content
  @Environment(\.kitNow) private var now
  @Environment(\.locale) private var locale
  @Environment(\.calendar) private var calendar
  @Environment(\.timeZone) private var timeZone

  var body: some View {
    content(Clock(now: now ?? .now, locale: locale, calendar: calendar, timeZone: timeZone))
  }
}
