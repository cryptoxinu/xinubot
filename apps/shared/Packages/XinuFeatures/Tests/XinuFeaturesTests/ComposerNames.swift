import XinuCompat
import XinuProtocol
import XinuStore

@testable import XinuFeatures

/// What is written belongs to the talk. Tests reach it through the screen that shows it.
extension ThreadModel {
  var text: String {
    get { composer.text }
    set { composer.text = newValue }
  }
  var ranges: [TextSpan] { composer.ranges }
  var problem: String? { composer.problem }
  var other: UnsentText? { composer.other }
  var about: String? { composer.about }
  var attachments: [AttachmentBlock] { composer.attachments }
  var attaching: Int { composer.attaching }
  var leftOut: String? { composer.leftOut }
  var canSend: Bool { composer.canSend }
  var readComposer: () async throws -> ComposerText {
    get { composer.readComposer }
    set { composer.readComposer = newValue }
  }
  func edited(_ change: TextChange) { composer.edited(change) }
  func take(_ items: [PickedItem]) async { await composer.take(items) }
  func send() async { await composer.send() }
  func takeBack(_ item: OutboxItem) async { await composer.takeBack(item) }
  func remove(at index: Int) { composer.remove(at: index) }
  func hasOriginal(at index: Int) -> Bool { composer.hasOriginal(at: index) }
  func isOriginal(at index: Int) -> Bool { composer.isOriginal(at: index) }
  func send(original: Bool, at index: Int) { composer.send(original: original, at: index) }
}
