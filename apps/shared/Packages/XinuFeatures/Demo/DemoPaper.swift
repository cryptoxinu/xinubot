#if DEBUG
  import CoreGraphics
  import CoreText
  import Foundation

  /// An invented letter as a real PDF, so that its first page can be shown.
  enum DemoPaper {
    private static let page = CGRect(x: 0, y: 0, width: 420, height: 594)
    private static let side: CGFloat = 30

    static let renewal: Data = {
      let data = NSMutableData()
      var box = page
      guard let consumer = CGDataConsumer(data: data),
        let context = CGContext(consumer: consumer, mediaBox: &box, nil)
      else { return Data() }
      context.beginPDFPage(nil)
      write("HARBOUR MUTUAL · MOTOR", at: 46, size: 9, grey: 0.45, context)
      write("Your renewal for 2027", at: 82, size: 18, bold: true, context)
      write(
        "Your cover renews on 1 February 2027. Nothing changes unless", at: 110, size: 11, context)
      write(
        "you tell us. The yearly price is lower than last year because you", at: 126, size: 11,
        context)
      write("made no claim.", at: 142, size: 11, context)
      let rows = [
        ("Cover", "Comprehensive"), ("Yearly price", "412.00 EUR"), ("Last year", "450.00 EUR"),
        ("Excess", "300.00 EUR"), ("Renews on", "1 February 2027"),
      ]
      for (index, row) in rows.enumerated() {
        let y = 174 + CGFloat(index) * 26
        context.setFillColor(gray: 0.85, alpha: 1)
        context.fill(
          CGRect(x: side, y: page.height - y + 18, width: page.width - 2 * side, height: 0.7))
        write(row.0, at: y, size: 11, context)
        write(row.1, at: y, size: 11, isRight: true, context)
      }
      context.endPDFPage()
      context.closePDF()
      return data as Data
    }()

    private static func write(
      _ text: String, at top: CGFloat, size: CGFloat, bold: Bool = false, grey: CGFloat = 0.1,
      isRight: Bool = false, _ context: CGContext
    ) {
      let font = CTFontCreateWithName(
        (bold ? "Helvetica-Bold" : "Helvetica") as CFString, size, nil)
      let words = NSAttributedString(
        string: text,
        attributes: [
          NSAttributedString.Key(kCTFontAttributeName as String): font,
          NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(
            gray: grey, alpha: 1),
        ])
      let line = CTLineCreateWithAttributedString(words)
      let width = CTLineGetTypographicBounds(line, nil, nil, nil)
      context.textPosition = CGPoint(
        x: isRight ? page.width - side - width : side, y: page.height - top)
      CTLineDraw(line, context)
    }
  }
#endif
