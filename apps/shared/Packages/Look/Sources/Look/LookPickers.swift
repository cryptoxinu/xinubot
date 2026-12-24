import SwiftUI

/// The sixteen shapes in a row that scrolls, all in the colour that is picked.
public struct ShapePicker: View {
  @Binding private var shape: AvatarShape
  private let colour: AvatarColour

  public init(_ shape: Binding<AvatarShape>, colour: AvatarColour) {
    _shape = shape
    self.colour = colour
  }

  public var body: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal) {
        HStack(spacing: Space.tight) {
          ForEach(AvatarShape.allCases, id: \.self) { one in
            Button {
              shape = one
            } label: {
              AvatarFigure(
                look: BotLook(slug: "", name: "", shape: one, colour: colour),
                pose: .still(.idle)
              )
              .frame(width: Size.shapeAvatar, height: Size.shapeAvatar)
              .frame(width: Size.shapeCell, height: Size.shapeCell)
              .background {
                if one == shape {
                  RoundedRectangle(cornerRadius: Corner.shapeCell).fill(Tint.fill)
                }
              }
            }
            .buttonStyle(RowStyle())
            .accessibilityLabel(one.rawValue.capitalized)
            .accessibilityAddTraits(one == shape ? .isSelected : [])
            .accessibilityIdentifier("shape.\(one.rawValue)")
          }
        }
      }
      .contentMargins(.horizontal, Space.card, for: .scrollContent)
      .scrollIndicators(.hidden)
      .onAppear { reader.scrollTo(shape, anchor: .leading) }
    }
    .sensoryFeedback(.selection, trigger: shape)
    .accessibilityElement(children: .contain).accessibilityLabel("Shape")
  }
}

/// The twelve colours in two rows.
public struct ColourPicker: View {
  @Binding private var colour: AvatarColour

  public init(_ colour: Binding<AvatarColour>) { _colour = colour }

  public var body: some View {
    LazyVGrid(
      columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: Self.across),
      spacing: Space.s
    ) {
      ForEach(AvatarColour.allCases, id: \.self) { one in
        Button {
          colour = one
        } label: {
          Circle().fill(one.body)
            .frame(width: Size.colourDot, height: Size.colourDot)
            .overlay {
              if one == colour {
                Circle().strokeBorder(Tint.ink, lineWidth: Space.hair).padding(-Self.ring)
              }
            }
            .frame(width: Size.touch, height: Size.touch).contentShape(.circle)
        }
        .buttonStyle(RowStyle())
        .accessibilityLabel(one.rawValue.capitalized)
        .accessibilityAddTraits(one == colour ? .isSelected : [])
        .accessibilityIdentifier("colour.\(one.rawValue)")
      }
    }
    .padding(.horizontal, Space.composer)
    .sensoryFeedback(.selection, trigger: colour)
    .accessibilityElement(children: .contain).accessibilityLabel("Colour")
  }

  private static let across = 6
  private static let ring: CGFloat = 5
}
