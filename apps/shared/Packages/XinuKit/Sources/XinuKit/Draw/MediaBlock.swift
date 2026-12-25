import Look
import SwiftUI
import XinuProtocol

/// Pictures of the owner's or of a step: one, a row, or two with a line between them.
struct MediaView: View {
  let block: MediaBlock
  @Environment(KitModel.self) private var model
  @Environment(\.kitForm) private var form
  @Environment(\.kitLeads) private var leads

  var body: some View {
    WithClock { clock in
      KitGroup(title: block.title, aside: block.aside?.amount(clock, in: model.view)) { pictures }
    }
  }

  /// At the head of a card a picture goes from edge to edge.
  private var frame: UnevenRoundedRectangle {
    let isHead = form == .card && leads
    let below = isHead ? Corner.card : KitCorner.picture
    let above = isHead ? 0 : below
    return UnevenRoundedRectangle(
      topLeadingRadius: above, bottomLeadingRadius: below, bottomTrailingRadius: below,
      topTrailingRadius: above)
  }

  @ViewBuilder private var pictures: some View {
    let all = block.pictures
    switch block.kind {
    case .beforeAfter where all.count == 2:
      BeforeAfter(before: all[0], after: all[1])
        .frame(
          height: form == .page && Size.target == Size.pointer
            ? KitSize.pictureLarge : KitSize.picture
        )
        .clipShape(frame)
    case .row where all.count > 1:
      StripScroll {
        ForEach(Array(all.enumerated()), id: \.offset) { _, picture in
          PictureTile(picture: picture, isClip: false)
            .frame(width: KitSize.pictureInRow, height: KitSize.pictureInRow)
            .clipShape(.kit(KitCorner.picture))
        }
      }
    default:
      if let first = all.first {
        PictureTile(picture: first, isClip: block.kind == .clip)
          .frame(
            height: form == .page && Size.target == Size.pointer
              ? KitSize.pictureLarge : KitSize.pictureOne
          )
          .clipShape(frame)
      }
    }
  }
}

private struct PictureTile: View {
  let picture: Picture
  let isClip: Bool
  @Environment(\.kitTap) private var tap

  var body: some View {
    Button {
      tap.show(picture.blob)
    } label: {
      BlobPicture(blob: picture.blob)
        .overlay { if isClip { PlayMark() } }
        .overlay(alignment: .bottomLeading) {
          if let caption = picture.caption { PictureLabel(caption).padding(Space.ten) }
        }
        .contentShape(.rect)
    }
    .buttonStyle(RowStyle())
    .accessibilityLabel(Text(verbatim: picture.alt ?? picture.caption ?? KitWords.picture))
    .accessibilityAddTraits(.isImage)
  }
}

/// Two pictures of the same place in one frame. The line between them is pulled.
struct BeforeAfter: View {
  let before: Picture
  let after: Picture
  @State private var share = 0.56
  @Environment(\.layoutDirection) private var direction

  var body: some View {
    GeometryReader { place in
      let x = place.size.width * share
      ZStack(alignment: .topLeading) {
        BlobPicture(blob: before.blob)
        BlobPicture(blob: after.blob)
          .mask(alignment: .trailing) { Rectangle().frame(width: place.size.width - x) }
        PictureDivider().frame(height: place.size.height).position(x: x, y: place.size.height / 2)
      }
      .overlay(alignment: .bottom) {
        HStack {
          PictureLabel(before.caption ?? KitWords.before)
          Spacer(minLength: 0)
          PictureLabel(after.caption ?? KitWords.after)
        }
        .padding(Space.ten)
      }
      .contentShape(.rect)
      .pulled { x in
        // The older picture stands where the words begin.
        let along = (direction == .rightToLeft ? place.size.width - x : x) / place.size.width
        share = min(max(along, 0), 1)
      }
    }
    .accessibilityElement(children: .ignore)
    .accessibilityLabel(Text(verbatim: spoken))
    .accessibilityValue(Text(verbatim: KitWords.shows(Rules.whole((1 - share) * 100))))
    .accessibilityAdjustableAction { way in
      share = min(max(share + (way == .increment ? -0.1 : 0.1), 0), 1)
    }
  }

  private var spoken: String {
    [
      before.caption ?? KitWords.before, before.alt, after.caption ?? KitWords.after, after.alt,
    ].compactMap(\.self).joined(separator: ". ")
  }
}

/// Takes the width it is given and lets its content run over the far edge.
private struct Leading: Layout {
  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let own = subviews.first?.sizeThatFits(.unspecified) ?? .zero
    return CGSize(width: proposal.width ?? own.width, height: own.height)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) { subviews.first?.place(at: bounds.origin, proposal: .unspecified) }
}

/// What scrolls sideways and shows the edge of the next one.
struct StripScroll<Content: View>: View {
  @ViewBuilder let content: Content
  @Environment(\.kitIsPicture) private var isPicture

  var body: some View {
    if isPicture {
      Leading { row }.clipped()
    } else {
      ScrollView(.horizontal) { row }.scrollIndicators(.hidden).scrollClipDisabled()
    }
  }

  private var row: some View { HStack(alignment: .top, spacing: Space.ten) { content } }
}
