import Look
import SwiftUI

/// The state of a run as one symbol on a round ground.
public struct TaskSign: View {
  private let state: TaskActivityAttributes.ContentState

  public init(_ state: TaskActivityAttributes.ContentState) { self.state = state }

  public var body: some View {
    Image(systemName: state.symbol).font(Letters.headerSymbol.semibold).foregroundStyle(Tint.ink)
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
      .frame(width: Size.touch, height: Size.touch).background(Tint.fill, in: .circle)
      .accessibilityHidden(true)
  }
}

/// How far a run is, in numbers alone.
struct TaskLine: View {
  private let state: TaskActivityAttributes.ContentState
  private let isStale: Bool

  init(_ state: TaskActivityAttributes.ContentState, isStale: Bool) {
    self.state = state
    self.isStale = isStale
  }

  var body: some View {
    Group {
      if isStale {
        Text("As of \(state.asOf, format: .dateTime.hour().minute())")
      } else if let total = state.stepsTotal {
        Text("Step \(state.stepsDone) of \(total)")
      } else if state.stepsDone > 0 {
        Text("^[\(state.stepsDone) step](inflect: true) done")
      }
    }
    .font(Letters.second).foregroundStyle(Tint.text2)
  }
}

/// A followed run on the lock screen. Anybody can read it there, so the title of the work is not in it.
public struct LockedTask<Act: View>: View {
  private let state: TaskActivityAttributes.ContentState
  private let isStale: Bool
  private let who: String?
  private let act: Act
  @Environment(\.dynamicTypeSize) private var textSize

  /// `who`: it is a call with them. `act` is the button below it.
  public init(
    _ state: TaskActivityAttributes.ContentState, isStale: Bool, who: String? = nil,
    @ViewBuilder act: () -> Act = { EmptyView() }
  ) {
    self.state = state
    self.isStale = isStale
    self.who = who
    self.act = act()
  }

  public var body: some View {
    // A call has a button as well, so larger words need the room of the label and some of the edges.
    let isTight = who != nil && textSize > .large
    VStack(alignment: .leading, spacing: isTight ? Space.tight : Space.m) {
      HStack(spacing: Space.m) {
        TaskSign(state)
        VStack(alignment: .leading, spacing: 0) {
          Text(who == nil ? state.words : state.callWords).font(Letters.lead)
          if let who {
            Text(verbatim: who).font(Letters.second).foregroundStyle(Tint.text2).lineLimit(1)
          }
          if who == nil || isStale { TaskLine(state, isStale: isStale) }
        }
        Spacer(minLength: 0)
        if !isTight {
          Text(verbatim: "Xinu Bot").font(Letters.caption).foregroundStyle(Tint.text2)
            .frame(maxHeight: .infinity, alignment: .top)
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      if let total = state.stepsTotal, total > 0 {
        ProgressView(value: Double(min(state.stepsDone, total)), total: Double(total))
          .tint(Tint.ink).accessibilityHidden(true)
      }
      if state.goesOn, !isStale { act }
    }
    .foregroundStyle(Tint.ink)
    .padding(.horizontal, Space.l).padding(.vertical, isTight ? Space.ten : Space.l)
    // The system cuts what is higher than its frame.
    .dynamicTypeSize(...(who == nil ? DynamicTypeSize.accessibility2 : .xxxLarge))
  }
}

/// How "Take over" looks under a call: as wide as the activity, so that a thumb finds it.
public struct TakeOverFace: View {
  public init() {}

  public var body: some View {
    Label("Take over", systemImage: "mic").font(Letters.message.semibold)
      .foregroundStyle(Tint.onInk)
      .frame(maxWidth: .infinity, minHeight: Size.touch)
      .background(Tint.ink, in: .capsule)
  }
}

/// The same in the open island, which anybody can open on a locked phone too.
public struct IslandTask: View {
  private let state: TaskActivityAttributes.ContentState
  private let isStale: Bool
  private let who: String?

  public init(
    _ state: TaskActivityAttributes.ContentState, isStale: Bool, who: String? = nil
  ) {
    self.state = state
    self.isStale = isStale
    self.who = who
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(who == nil ? state.words : state.callWords).font(Letters.lead)
      if let who, !isStale {
        Text(verbatim: who).font(Letters.second).foregroundStyle(Tint.text2)
      } else {
        TaskLine(state, isStale: isStale)
      }
    }
    .lineLimit(1)
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }
}
