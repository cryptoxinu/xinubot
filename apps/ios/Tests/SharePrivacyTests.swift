import Look
import SwiftUI
import Testing
import UIKit

@testable import XinuShared

@MainActor @Suite struct SharePrivacyTests {
  /// Draw the field in a window, as in the share page pictures. Compare within this run.
  private func drawn(_ step: ShareStep, _ words: String, locked: Bool) throws -> Data {
    let page = SharePage(
      step: step,
      items: [.text(words), .file(name: "\(words).pdf", type: "application/pdf", path: "1")],
      left: ["Left out \(words)"], comment: .constant("Keep \(words)"), save: {}, close: {}
    ).environment(\.glassIsSolid, true).redacted(reason: locked ? .privacy : [])
    let host = UIHostingController(rootView: page)
    let scene = try #require(
      UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    window.frame = CGRect(x: 0, y: 0, width: 393, height: 640)
    window.rootViewController = host
    window.isHidden = false
    defer { window.isHidden = true }
    window.layoutIfNeeded()
    host.view.layoutIfNeeded()
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    let image = UIGraphicsImageRenderer(size: window.bounds.size, format: format)
      .image { window.layer.render(in: $0.cgContext) }
    return try #require(image.cgImage?.dataProvider?.data as Data?)
  }

  @Test func aRedactedShareIsTheSameWhateverIsInIt() throws {
    let first = "A"
    let second = "The list for the market on Saturday"
    let locked = try drawn(.ready, first, locked: true)
    #expect(try drawn(.ready, second, locked: true) == locked)
    #expect(try drawn(.failed("Could not read \(second)"), second, locked: true) == locked)
    #expect(try drawn(.reading, first, locked: true) == locked)
    #expect(try drawn(.saved, second, locked: true) == locked)

    let open = try [drawn(.ready, first, locked: false), drawn(.ready, second, locked: false)]
    #expect(Set(open + [locked]).count == 3)
  }

  /// A failure and what was left out are heard too, each once.
  @Test func whatThePageSaysIsAnnounced() {
    let (large, many) = ("Too large.", "Too many.")
    #expect(SharePage.said(.reading, left: [large]).isEmpty, "it is said when the page is there")
    #expect(SharePage.said(.ready, left: [large]) == [large])
    #expect(SharePage.said(.failed("Nothing to share."), left: [large]) == ["Nothing to share."])
    #expect(SharePage.said(.saved, left: [large]).count == 1)
    #expect(SharePage.news(from: [], to: [large]) == [large])
    #expect(SharePage.news(from: [large], to: [large, many]) == [many])
    #expect(SharePage.news(from: [large], to: [large]).isEmpty)
  }

  @Test func theHostAndProtectedDataMustBothBeBack() {
    let center = NotificationCenter()
    let host = NSExtensionContext()
    let page = UIView()
    let curtain = UIView()
    var available = false
    let privacy = SharePrivacy(
      context: host, page: page, curtain: curtain, center: center, canOpen: { available })
    func check(covered: Bool) {
      #expect(page.isHidden == covered)
      #expect(page.accessibilityElementsHidden == covered)
      #expect(page.isUserInteractionEnabled != covered)
      #expect(curtain.isHidden != covered)
      #expect(privacy.canSave != covered)
    }

    check(covered: true)
    available = true
    center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    check(covered: false)
    center.post(name: .NSExtensionHostWillResignActive, object: host)
    check(covered: true)
    center.post(name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
    center.post(name: .NSExtensionHostDidBecomeActive, object: host)
    check(covered: true)
    center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    check(covered: false)

    center.post(name: .NSExtensionHostDidEnterBackground, object: host)
    center.post(name: UIApplication.protectedDataDidBecomeAvailableNotification, object: nil)
    center.post(name: .NSExtensionHostWillEnterForeground, object: host)
    center.post(name: .NSExtensionHostDidBecomeActive, object: NSExtensionContext())
    check(covered: true)
    available = false
    center.post(name: .NSExtensionHostDidBecomeActive, object: host)
    check(covered: true)
    available = true
    center.post(name: .NSExtensionHostDidBecomeActive, object: host)
    check(covered: false)
    center.post(name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
    check(covered: true)
  }
}
