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
  /// What a finger moved. Nothing in it: all stands as it was sent.
  public private(set) var state: KitState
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

  public init(_ view: KitView, state: KitState = [:]) {
    sent = view
    self.view = view
    self.state = state
    work()
  }

  /// A newer revision of the same view. What the owner chose stays where the control is still there.
  public func take(_ view: KitView) {
    sent = view
    work()
  }

  func move(to state: KitState) {
    guard state != self.state else { return }
    self.state = state
    work()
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

  /// Opens the fields of an entry that is there already.
  func edit(_ form: BlockId) { openForms.insert(form) }

  /// Which tab is up.
  func openTab(_ tabs: TabsBlock) -> Int {
    let id = state[tabs.id]?.text
    return tabs.tabs.firstIndex { ($0.id ?? $0.title) == id } ?? 0
  }

  private func work() {
    var view = sent
    view.blocks = view.blocks.map { block in
      guard case .calendar(var calendar) = block,
        let day = state[Rules.key(calendar.id, .day)]?.text
      else { return block }
      calendar.day = day
      return .calendar(calendar)
    }
    // Parts without a drawing become words last, as other parts may count their rows.
    self.view = Rules.derive(view, state: state).view.inPlainWords
  }

  /// What stands in every control, moved or not.
  var standing: KitState { view.standing(state) }

  /// Whether a block is there at all, by what stands in the controls.
  func stands(_ block: Block) -> Bool {
    guard let when = block.when else { return true }
    let state = standing
    return Rules.matches(state, when, state)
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
