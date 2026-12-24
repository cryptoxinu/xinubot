import Look
import SwiftUI
import XinuProtocol

/// A heading with one count or one quiet act at its right, close to what it stands over.
struct KitGroup<Content: View>: View {
  let title: String?
  var aside: String?
  var action: Action?
  @ViewBuilder let content: Content

  var body: some View {
    if title == nil, aside == nil, action == nil {
      content
    } else {
      VStack(alignment: .leading, spacing: KitSpace.heading) {
        Heading(title: title ?? "", aside: aside, action: action)
        content.environment(\.kitIsGrouped, true)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    }
  }
}

/// A name and what stands at its right. In the largest letters there is no room beside it, so it stands below.
struct Sides<Name: View, Note: View>: View {
  var gap = Space.s
  @ViewBuilder let name: Name
  @ViewBuilder let note: Note
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    if size.isAccessibilitySize {
      VStack(alignment: .leading, spacing: 0) {
        name
        note
      }
      .frame(maxWidth: .infinity, alignment: .leading)
    } else {
      Beside(gap: gap) {
        name
        note.multilineTextAlignment(.trailing)
      }
    }
  }
}

struct Heading: View {
  let title: String
  var aside: String?
  var action: Action?

  var body: some View {
    Sides {
      Text(verbatim: title).letters(.heading).foregroundStyle(Tint.ink).cut()
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityAddTraits(.isHeader)
    } note: {
      if let action {
        KitWord(action: action)
      } else if let aside {
        Text(verbatim: aside).letters(.smallNumbers).foregroundStyle(Tint.text2).wraps()
      }
    }
  }
}

/// A quiet act: ink with a small sign, so that it never reads as a caption.
struct KitWord: View {
  let action: Action
  var row: RowId?
  @Environment(\.kitTap) private var tap
  @Environment(KitModel.self) private var model

  var body: some View {
    Button {
      tap(action, row: row)
    } label: {
      HStack(spacing: after == nil ? Space.xs : KitSpace.arrow) {
        if let before { sign(before) }
        Text(verbatim: action.label).letters(.word).multilineTextAlignment(.leading)
        if let after { sign(after) }
      }
      .foregroundStyle(before == nil && after == nil ? Tint.danger : Tint.ink)
      .wraps()
    }
    .buttonStyle(RowStyle()).target(drawn: Size.pointer)
    .accessibilityIdentifier("kit.act.\(action.id)")
  }

  private func sign(_ name: String) -> some View {
    Image(systemName: name).font(name.hasPrefix("chevron") ? KitSymbol.chevron : KitSymbol.word)
      .symbolRenderingMode(.monochrome)
      .accessibilityHidden(true)
  }

  private var known: QuietAction.Act? {
    QuietAction.Act.allCases.first { String(localized: $0.words) == action.label }
  }
  private var before: String? {
    switch action.does.onDevice?.op {
    case .copy: "doc.on.doc"
    case .shuffle: "repeat"
    case .reset: startsAnother ? "plus" : "arrow.uturn.backward"
    default: known?.symbol ?? (action.does.record?.op == .add ? "plus" : nil)
    }
  }
  /// To empty a form that is saved is to begin the next entry.
  private var startsAnother: Bool {
    guard case .section(let form) = action.does.onDevice?.block.flatMap(model.view.block) else {
      return false
    }
    return model.blocks(form.blocks).contains { block in
      if case .button(let button) = block {
        model.action(button.action)?.does.record != nil
      } else {
        false
      }
    }
  }
  private var after: String? {
    guard before == nil, known != .stop else { return nil }
    return action.does.onDevice?.op == .sort ? "chevron.down" : "chevron.right"
  }
}

/// An act on a capsule. The black one is the main act of the view; the kit allows one.
struct KitPill: View {
  let action: Action
  var row: RowId?
  var size = PillSize.regular
  @Environment(\.kitTap) private var tap
  @Environment(KitModel.self) private var model

  var body: some View {
    Pill(
      model.isMain(action, row: row) ? .main : .pale, size: size, id: "kit.act.\(action.id)",
      action: { tap(action, row: row) }, words: { Text(verbatim: action.label).wraps() })
  }
}

/// The line that says what a cut leaves out.
struct MoreLine: View {
  let words: String
  var indent: CGFloat = 0
  @Environment(\.kitTap) private var tap
  @Environment(\.dynamicTypeSize) private var size

  var body: some View {
    Button {
      tap.open()
    } label: {
      HStack(spacing: Space.xs) {
        Text(verbatim: words).letters(.more).multilineTextAlignment(.leading).wraps()
        Image(systemName: "chevron.right").font(KitSymbol.chevron).accessibilityHidden(true)
      }
      .foregroundStyle(Tint.ink)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.top, Space.xs).padding(.leading, size.isAccessibilitySize ? 0 : indent)
    }
    .buttonStyle(RowStyle()).target(drawn: Size.pointer)
  }
}
