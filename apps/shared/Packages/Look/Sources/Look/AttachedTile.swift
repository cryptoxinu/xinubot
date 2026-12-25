import SwiftUI

/// A file that waits in the composer: a picture as itself, another file with its name, and a mark that takes it away.
public struct AttachedTile: View {
  /// What a tile shows while its file is still read.
  public enum Face {
    case picture(Image)
    case file(name: String, mime: String)
    case waits
  }

  private let face: Face
  private let isOriginal: Bool

  public init(_ face: Face, isOriginal: Bool = false) {
    self.face = face
    self.isOriginal = isOriginal
  }

  public var body: some View {
    Group {
      switch face {
      case .picture(let image):
        // What fills the square decides its own size, so the square is drawn first and the picture over it.
        Tint.fillSoft.overlay { image.resizable().scaledToFill() }
          .frame(width: Size.attached, height: Size.attached)
          .overlay(alignment: .bottomLeading) { if isOriginal { original } }
      case .file(let name, let mime):
        HStack(spacing: Space.s) {
          FileTile(name: name, mime: mime)
          Text(verbatim: name).font(Letters.small).foregroundStyle(Tint.ink)
            .lineLimit(2).truncationMode(.middle)
            .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        }
        .padding(.leading, Space.s).padding(.trailing, Space.xl)
        .frame(width: Size.attachedWide, height: Size.attached, alignment: .leading)
        .background(Tint.fillSoft)
      case .waits:
        ProgressView().frame(width: Size.attached, height: Size.attached).background(Tint.fillSoft)
      }
    }
    .clipShape(.rect(cornerRadius: Corner.face))
    .contentShape(.rect(cornerRadius: Corner.face))
  }

  private var original: some View {
    Text("Original").font(Letters.tiny).foregroundStyle(Tint.onInk)
      .dynamicTypeSize(...DynamicTypeSize.large)
      .padding(.horizontal, Space.xs).padding(.vertical, Space.hair)
      .background(Tint.ink, in: .capsule)
      .padding(Space.xs)
  }
}

/// Takes one of them away. The mark is small, and what a finger hits is larger.
public struct RemoveMark: View {
  private let name: String
  private let action: () -> Void

  public init(_ name: String, action: @escaping () -> Void) {
    self.name = name
    self.action = action
  }

  public var body: some View {
    Button(action: action) {
      Image(systemName: "xmark").font(Letters.chevron)
        .dynamicTypeSize(...DynamicTypeSize.large)
        .foregroundStyle(Tint.onInk)
        .frame(width: Size.removeMark, height: Size.removeMark)
        .background(Tint.ink, in: .circle)
        .padding(Space.xs)
        .frame(width: Size.removeTouch, height: Size.removeTouch, alignment: .topTrailing)
        .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(Text("Remove \(name)"))
  }
}
