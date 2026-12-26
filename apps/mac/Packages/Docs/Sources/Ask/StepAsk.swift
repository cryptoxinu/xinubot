/// What `xinu-docs` is asked, as far as it needs to know: the parameters of `docs.start` in the JSON that Xinu Host passes on.
/// It has a form of its own, so that the program that opens files from outside carries nothing of the protocol. The closed
/// sandbox would not let it load a framework that lies beside it either.
public struct StepAsk: Decodable, Sendable {
  public enum Op: String, Decodable, Sendable { case render, read, ocr, print }
  public enum Form: String, Decodable, Sendable { case raw, png }
  public struct Page: Decodable, Sendable {
    /// Which of the files, from 0.
    public let file: Int
    /// From 1.
    public let page: Int
    public let turn: Int?
  }
  public let op: Op
  public let files: [String]
  public let pages: [Page]?
  public let dpi: Int?
  public let edge: Int?
  public let form: Form?
  public let languages: [String]?
}
