import Foundation
import Look
import SwiftUI
import Testing
import XinuVerify

@testable import XinuCards
@testable import XinuFeatures

/// The sheet of one call beside the pictures of it in `Pictures`, whole, as it gets signed. How to take them anew stands
/// at `LookPicture`.
@MainActor @Suite struct CallPictures {
  private static let now = Date(timeIntervalSince1970: 1_798_800_000)
  nonisolated private static let sizes: [DynamicTypeSize] =
    Size.target == Size.touch ? [.large, .accessibility5] : [.large]

  @Test(arguments: Self.sizes) func theSheetOfACall(size: DynamicTypeSize) throws {
    let samples = Samples(now: Self.now)
    let call = try verify(call: samples.card(samples.callToSign()))
    let sheet = VStack(alignment: .leading, spacing: 0) { CallPage(call: call, now: Self.now) }
      .padding(Space.page)
    let problems = LookPicture.check(
      sheet, "call-sheet-\(size == .large ? "usual" : "largest")", size: size)
    #expect(problems.isEmpty, "\(problems.joined(separator: "\n"))")
  }
}
