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
public struct LockedTask: View {
  private let state: TaskActivityAttributes.ContentState
  private let isStale: Bool

  public init(_ state: TaskActivityAttributes.ContentState, isStale: Bool) {
    self.state = state
    self.isStale = isStale
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: Space.m) {
      HStack(spacing: Space.m) {
        TaskSign(state)
        VStack(alignment: .leading, spacing: 0) {
          Text(state.words).font(Letters.lead)
          TaskLine(state, isStale: isStale)
        }
        Spacer(minLength: 0)
        Text(verbatim: "Xinu Bot").font(Letters.caption).foregroundStyle(Tint.text2)
          .frame(maxHeight: .infinity, alignment: .top)
      }
      .fixedSize(horizontal: false, vertical: true)
      if let total = state.stepsTotal, total > 0 {
        ProgressView(value: Double(min(state.stepsDone, total)), total: Double(total))
          .tint(Tint.ink).accessibilityHidden(true)
      }
    }
    .foregroundStyle(Tint.ink).padding(Space.l)
    // The system cuts what is higher than its frame.
    .dynamicTypeSize(...DynamicTypeSize.accessibility2)
  }
}

/// The same in the open island, which anybody can open on a locked phone too.
public struct IslandTask: View {
  private let state: TaskActivityAttributes.ContentState
  private let isStale: Bool

  public init(_ state: TaskActivityAttributes.ContentState, isStale: Bool) {
    self.state = state
    self.isStale = isStale
  }

  public var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(state.words).font(Letters.lead)
      TaskLine(state, isStale: isStale)
    }
    .lineLimit(1)
    .foregroundStyle(Tint.ink)
    .frame(maxWidth: .infinity, alignment: .leading)
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }
}
