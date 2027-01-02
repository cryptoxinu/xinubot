import SwiftUI

/// One change of a text, in UTF-16 units.
public struct TextChange: Equatable, Sendable {
  public let range: NSRange
  public let replacement: String
  /// It came from the pasteboard or was dropped, so the owner did not type it.
  public let isPasted: Bool

  public init(range: NSRange, replacement: String, isPasted: Bool) {
    self.range = range
    self.replacement = replacement
    self.isPasted = isPasted
  }
}

/// A growing text field that tells typed text from pasted text. SwiftUI's own field reports only the result.
public struct EntryView {
  @Binding var text: String
  #if os(macOS)
    @Environment(\.entryEscape) private var escape
  #endif
  let label: String
  let maxLines: Int
  /// On the Mac each new number asks for the keyboard. On a phone a finger does.
  let focus: Int?
  /// How often the app has asked the owner to write here. Each new time the field takes the keyboard.
  let calls: Int
  let onChange: (TextChange) -> Void
  /// Return on a hardware keyboard. Shift and Return make a new line.
  let onSubmit: () -> Void
  /// Files and pictures from the pasteboard. Text beside them is what counts, as when cells are copied from a table.
  let onFiles: ([NSItemProvider]) -> Void

  public init(
    text: Binding<String>, label: String, maxLines: Int = 8, focus: Int? = nil, calls: Int = 0,
    onChange: @escaping (TextChange) -> Void, onSubmit: @escaping () -> Void,
    onFiles: @escaping ([NSItemProvider]) -> Void = { _ in }
  ) {
    _text = text
    self.label = label
    self.maxLines = maxLines
    self.focus = focus
    self.calls = calls
    self.onChange = onChange
    self.onSubmit = onSubmit
    self.onFiles = onFiles
  }
}

extension EntryView.Coordinator {
  /// Before SwiftUI takes the new text, it finishes what was waiting to be drawn, and that still has the old one. The
  /// field would put it over the key that was just typed.
  fileprivate func tell(_ text: String) {
    isTelling = true
    defer { isTelling = false }
    parent.text = text
  }

  /// Whether the app asks for words that it had not asked for before.
  fileprivate func isCalled(_ calls: Int) -> Bool {
    defer { answered = calls }
    return calls > answered
  }
}

#if canImport(UIKit)
  import UIKit

  extension EntryView: UIViewRepresentable {
    public func makeCoordinator() -> Coordinator { Coordinator(self) }

    public func makeUIView(context: Context) -> EntryTextView {
      let view = EntryTextView()
      view.delegate = context.coordinator
      view.pasteDelegate = context.coordinator
      view.onSubmit = { [weak coordinator = context.coordinator] in coordinator?.parent.onSubmit() }
      view.onFiles = { [weak coordinator = context.coordinator] in coordinator?.parent.onFiles($0) }
      view.font = .preferredFont(forTextStyle: .callout)
      view.adjustsFontForContentSizeCategory = true
      view.backgroundColor = .clear
      view.textContainerInset = .zero
      view.textContainer.lineFragmentPadding = 0
      view.isScrollEnabled = false
      view.accessibilityLabel = label
      view.accessibilityIdentifier = "composer.text"
      view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
      return view
    }

    public func updateUIView(_ view: EntryTextView, context: Context) {
      context.coordinator.parent = self
      if context.coordinator.isCalled(calls) { Task { _ = view.becomeFirstResponder() } }
      guard !context.coordinator.isTelling else { return }
      if view.text != text, view.markedTextRange == nil { view.text = text }
    }

    public func sizeThatFits(
      _ proposal: ProposedViewSize, uiView: EntryTextView, context: Context
    ) -> CGSize? {
      guard let width = proposal.width, width > 0, width.isFinite else { return nil }
      let line = uiView.font?.lineHeight ?? 20
      let fits = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
      let limit = line * CGFloat(maxLines)
      let scrolls = fits > limit
      if uiView.isScrollEnabled != scrolls {
        Task { @MainActor in uiView.isScrollEnabled = scrolls }
      }
      return CGSize(width: width, height: max(line, min(fits, limit)))
    }

    @MainActor
    public final class Coordinator: NSObject, UITextViewDelegate, UITextPasteDelegate {
      var parent: EntryView
      fileprivate var isTelling = false
      fileprivate var answered = 0
      private var pasting = false

      init(_ parent: EntryView) { self.parent = parent }

      public func textView(
        _ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String
      ) -> Bool {
        parent.onChange(TextChange(range: range, replacement: text, isPasted: pasting))
        return true
      }

      public func textViewDidChange(_ view: UITextView) { tell(view.text) }

      /// Every paste and drop ends here, so nothing pasted can pass for typed.
      public func textPasteConfigurationSupporting(
        _ support: any UITextPasteConfigurationSupporting,
        performPasteOf attributed: NSAttributedString, to range: UITextRange
      ) -> UITextRange {
        guard let view = support as? UITextView else { return range }
        pasting = true
        defer { pasting = false }
        let start = view.offset(from: view.beginningOfDocument, to: range.start)
        let length = view.offset(from: range.start, to: range.end)
        let text = attributed.string
        parent.onChange(
          TextChange(
            range: NSRange(location: start, length: length), replacement: text, isPasted: true))
        view.textStorage.replaceCharacters(
          in: NSRange(location: start, length: length),
          with: NSAttributedString(string: text, attributes: view.typingAttributes))
        tell(view.text)
        let end =
          view.position(from: view.beginningOfDocument, offset: start + text.utf16.count)
          ?? view.endOfDocument
        view.selectedTextRange = view.textRange(from: end, to: end)
        view.invalidateIntrinsicContentSize()
        return view.textRange(from: end, to: end) ?? range
      }
    }
  }

  public final class EntryTextView: UITextView {
    var onSubmit: () -> Void = {}
    var onFiles: ([NSItemProvider]) -> Void = { _ in }

    public override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      if action == #selector(paste(_:)), PastedFiles.areThere(UIPasteboard.general) { return true }
      return super.canPerformAction(action, withSender: sender)
    }

    public override func paste(_ sender: Any?) {
      let files = PastedFiles.on(UIPasteboard.general)
      if files.isEmpty { super.paste(sender) } else { onFiles(files) }
    }

    public override var keyCommands: [UIKeyCommand]? {
      let command = UIKeyCommand(input: "\r", modifierFlags: [], action: #selector(submit))
      command.wantsPriorityOverSystemBehavior = true
      return [command]
    }

    @objc private func submit() { onSubmit() }
  }
#else
  import AppKit

  extension EntryView: NSViewRepresentable {
    public func makeCoordinator() -> Coordinator { Coordinator(self) }

    public func makeNSView(context: Context) -> NSScrollView {
      let view = EntryTextView()
      view.delegate = context.coordinator
      view.onEscape = { [weak coordinator = context.coordinator] in
        guard let escape = coordinator?.parent.escape else { return false }
        escape()
        return true
      }
      view.onSubmit = { [weak coordinator = context.coordinator] in coordinator?.parent.onSubmit() }
      view.onFiles = { [weak coordinator = context.coordinator] in
        coordinator?.parent.onFiles($0)
      }
      view.onWindow = { [weak coordinator = context.coordinator] in coordinator?.focus($0) }
      view.font = Self.font
      view.isRichText = false
      view.importsGraphics = false
      view.allowsUndo = true
      view.drawsBackground = false
      view.textContainerInset = .zero
      view.textContainer?.lineFragmentPadding = 0
      view.isVerticallyResizable = true
      view.autoresizingMask = [.width]
      view.textContainer?.widthTracksTextView = true
      view.setAccessibilityLabel(label)
      view.setAccessibilityIdentifier("composer.text")
      let scroll = NSScrollView()
      scroll.drawsBackground = false
      scroll.hasVerticalScroller = false
      scroll.documentView = view
      return scroll
    }

    private static var font: NSFont { .systemFont(ofSize: Compat.grown(14)) }

    public func updateNSView(_ scroll: NSScrollView, context: Context) {
      context.coordinator.parent = self
      guard let view = scroll.documentView as? EntryTextView else { return }
      let isEnabled = context.environment.isEnabled
      if view.isEditable != isEnabled {
        view.isEditable = isEnabled
        view.isSelectable = isEnabled
        if !isEnabled, view.window?.firstResponder === view { view.window?.makeFirstResponder(nil) }
      }
      if context.coordinator.isCalled(calls), isEnabled {
        Task { if view.isEditable { view.window?.makeFirstResponder(view) } }
      }
      guard !context.coordinator.isTelling else { return }
      if view.string != text, !view.hasMarkedText() { view.string = text }
      if view.font != Self.font { view.font = Self.font }
      context.coordinator.focus(view)
    }

    public func sizeThatFits(
      _ proposal: ProposedViewSize, nsView: NSScrollView, context: Context
    ) -> CGSize? {
      guard let width = proposal.width, width > 0, width.isFinite,
        let view = nsView.documentView as? NSTextView, let font = view.font
      else { return nil }
      let line = NSLayoutManager().defaultLineHeight(for: font)
      let fits = (view.string as NSString).boundingRect(
        with: CGSize(width: width, height: .greatestFiniteMagnitude),
        options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font]
      ).height
      return CGSize(width: width, height: max(line, min(ceil(fits), line * CGFloat(maxLines))))
    }

    @MainActor
    public final class Coordinator: NSObject, NSTextViewDelegate {
      var parent: EntryView
      fileprivate var isTelling = false
      private var focused: Int?
      fileprivate var answered = 0

      init(_ parent: EntryView) { self.parent = parent }

      public func textView(
        _ view: NSTextView, shouldChangeTextIn range: NSRange, replacementString text: String?
      ) -> Bool {
        guard let text else { return true }
        let pasted = (view as? EntryTextView)?.isPasting ?? false
        parent.onChange(TextChange(range: range, replacement: text, isPasted: pasted))
        return true
      }

      public func textDidChange(_ notification: Notification) {
        guard let view = notification.object as? NSTextView else { return }
        tell(view.string)
      }

      /// Once for each time it is asked, and only when it can be had.
      func focus(_ view: EntryTextView) {
        guard let focus = parent.focus, focus != focused, view.isEditable, let window = view.window
        else { return }
        focused = focus
        window.makeFirstResponder(view)
      }
    }
  }

  public final class EntryTextView: NSTextView {
    var onSubmit: () -> Void = {}
    var onEscape: () -> Bool = { false }
    var onFiles: ([NSItemProvider]) -> Void = { _ in }
    var onWindow: (EntryTextView) -> Void = { _ in }
    private(set) var isPasting = false

    public override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      onWindow(self)
    }

    /// Tab leads on to the next control. A message has no use for a tab.
    public override func insertTab(_ sender: Any?) { window?.selectNextKeyView(sender) }
    public override func insertBacktab(_ sender: Any?) { window?.selectPreviousKeyView(sender) }

    /// Plain Escape belongs to the window before the field can offer completions. An input method gets it first.
    public override func keyDown(with event: NSEvent) {
      if event.charactersIgnoringModifiers == "\u{1B}",
        event.modifierFlags.intersection([.shift, .control, .option, .command]).isEmpty,
        isEditable, !hasMarkedText(), onEscape()
      {
        return
      }
      super.keyDown(with: event)
    }

    /// A file that is dropped here goes to the talk behind this field, so the field takes words alone.
    public override var acceptableDragTypes: [NSPasteboard.PasteboardType] { [.string] }

    public override func paste(_ sender: Any?) {
      let files = PastedFiles.on(.general)
      if files.isEmpty { super.paste(sender) } else { onFiles(files) }
    }

    public override func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool
    {
      if item.action == #selector(paste(_:)), !PastedFiles.on(.general).isEmpty { return true }
      return super.validateUserInterfaceItem(item)
    }

    /// Every paste, drop and service ends here.
    public override func readSelection(
      from pasteboard: NSPasteboard, type: NSPasteboard.PasteboardType
    ) -> Bool {
      isPasting = true
      defer { isPasting = false }
      return super.readSelection(from: pasteboard, type: type)
    }

    public override func insertNewline(_ sender: Any?) {
      if NSApp.currentEvent?.modifierFlags.contains(.shift) == true {
        super.insertNewline(sender)
      } else {
        onSubmit()
      }
    }
  }
#endif
