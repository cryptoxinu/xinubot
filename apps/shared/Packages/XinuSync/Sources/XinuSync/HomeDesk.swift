import Foundation
import Observation
import XinuPlatform
import XinuProtocol

/// Tells the server when the owner comes home and leaves. It lives as long as the app, and the system starts the app for
/// it, also behind the lock.
@MainActor @Observable
public final class HomeDesk {
  public enum Trouble: Sendable, Equatable {
    /// The phone did not find out where it is.
    case notFound
    /// The phone could not keep the place.
    case notKept
  }

  /// The same word goes again after this, so that the server goes on believing it. It counts a phone that says nothing
  /// for 30 days as unknown.
  static let again: TimeInterval = 24 * 60 * 60
  /// On the doorstep the phone changes from one network to another, and the first try often finds none.
  static let pauses: [Duration] = [.seconds(1), .seconds(3), .seconds(6)]

  public private(set) var home: String?
  public private(set) var isOn = false
  public private(set) var permission: HomePermission
  public private(set) var trouble: Trouble?
  public private(set) var isBusy = false
  /// How it is now, as far as this phone knows.
  public private(set) var word: HomeWord?
  /// The server has the last word of this phone.
  public private(set) var isTold = true

  @ObservationIgnored private let watch: HomeWatch
  @ObservationIgnored private let send: @MainActor (HomeBook.Said) async throws -> Void
  @ObservationIgnored private let clock: any Clock<Duration>
  @ObservationIgnored private let now: @Sendable () -> Date
  @ObservationIgnored private var listening: Task<Void, Never>?
  @ObservationIgnored private var telling: Task<Void, Never>?

  public init(
    _ watch: HomeWatch, clock: any Clock<Duration> = ContinuousClock(),
    now: @escaping @Sendable () -> Date = { Date() },
    send: @escaping @MainActor (HomeBook.Said) async throws -> Void
  ) {
    self.watch = watch
    self.clock = clock
    self.now = now
    self.send = send
    permission = watch.region.permission
  }

  /// It works: the owner is seen coming and going, whether the app is open or not.
  public var works: Bool { isOn && permission == .always }

  /// At the start of the app, before anything else: the system hands over what happened only to a watch that is there.
  public func open() {
    guard listening == nil else { return }
    let news = watch.region.news
    listening = Task { [weak self] in
      for await one in news { self?.take(one) }
    }
    look()
  }

  /// The app is in front, or was woken: the owner may have changed what it may do, and what did not get through goes now.
  @discardableResult
  public func look() -> Task<Void, Never> {
    permission = watch.region.permission
    guard let book = try? watch.records.read() else { return tell() }
    show(book)
    if permission == .always { goOn(book) }
    return book.place != nil && permission != .always ? note(.unknown, at: now()) : tell()
  }

  /// The owner says that they are at home now, and that this may be watched.
  public func turnOn(home selected: String? = nil) async {
    guard !isBusy else { return }
    isBusy = true
    defer { isBusy = false }
    trouble = nil
    permission = await watch.region.ask()
    guard permission == .always || permission == .whileOpen else { return }
    guard let here = await watch.region.find() else {
      trouble = .notFound
      return
    }
    let place = HomePlace(lat: here.lat, lon: here.lon)
    // Until it may watch always nothing is claimed of coming and going.
    if isOn && home != selected {
      await turnOff()
      guard isTold, !isOn else {
        trouble = .notKept
        return
      }
    }
    let said = HomeBook.Said(permission == .always ? .home : .unknown, at: now(), home: selected)
    guard change({ ($0.place, $0.now) = (place, said) }) else {
      trouble = .notKept
      return
    }
    if permission == .always { watch.region.watch(place) }
    await tell().value
  }

  /// The place goes from this phone, and the server hears that it is not told any more.
  public func turnOff() async {
    watch.region.watch(nil)
    trouble = nil
    guard change({ ($0.place, $0.now) = (nil, HomeBook.Said(.unknown, at: now(), home: home)) })
    else {
      trouble = .notKept
      return
    }
    await tell().value
  }

  public func openSettings() { watch.region.openSettings() }

  /// Another server, or the same one with this phone as a new device: it has heard nothing yet.
  func tellAnew() {
    change { $0.told = nil }
    tell()
  }

  /// The pairing is over.
  func forget() {
    telling?.cancel()
    watch.region.watch(nil)
    try? watch.records.clear()
    show(HomeBook())
    isTold = true
  }

  private func take(_ news: HomeNews) {
    switch news {
    case .permission(let new):
      let old = permission
      permission = new
      guard new != old, let book = try? watch.records.read(), book.place != nil else { return }
      if new == .always {
        goOn(book)
      } else {
        note(.unknown, at: now())
      }
    case .crossed(let word, let at): note(word, at: at)
    }
  }

  private func goOn(_ book: HomeBook) {
    guard let place = book.place else { return }
    // Nobody looked for a while. A watch that begins anew says by itself how it is, and one that goes on says only
    // what changes.
    if book.now?.word == .unknown { watch.region.watch(nil) }
    watch.region.watch(place)
  }

  @discardableResult
  private func note(_ word: HomeWord, at: Date) -> Task<Void, Never> {
    // What was noticed before the last word is no news, and a watch that was ended has nothing to say.
    change {
      guard $0.place != nil, $0.now.map({ $0.at <= at && $0.word != word }) ?? true else { return }
      $0.now = HomeBook.Said(word, at: at, home: home)
    }
    return tell()
  }

  @discardableResult
  private func change(_ work: (inout HomeBook) -> Void) -> Bool {
    guard var book = try? watch.records.read() else { return false }
    let old = book
    work(&book)
    if book != old, (try? watch.records.write(book)) == nil { return false }
    show(book)
    return true
  }
  private func show(_ book: HomeBook) {
    isOn = book.place != nil
    home = book.now?.home
    word = book.now?.word
    isTold =
      book.now == nil || (book.now?.word == book.told?.word && book.now?.home == book.told?.home)
  }

  /// One after the other: an "away" that is overtaken by the "home" after it would be the last word.
  @discardableResult
  private func tell() -> Task<Void, Never> {
    guard next() != nil else { return telling ?? Task {} }
    let before = telling
    let mine = Task { [weak self, region = watch.region] in
      await before?.value
      guard !Task.isCancelled else { return }
      await region.awake { await self?.tellNow() }
    }
    telling = mine
    return mine
  }
  /// What does not get through is kept, and goes at the next look: at a crossing, a push, a refresh or when the app is
  /// opened.
  private func tellNow() async {
    for pause in Self.pauses.map(Optional.some) + [nil] {
      // Read anew each time: the owner can have come back in the meantime.
      guard let said = next() else { return }
      if (try? await send(said)) != nil {
        guard !Task.isCancelled else { return }
        change { $0.told = said }
        return
      }
      guard let pause, (try? await clock.sleep(for: pause)) != nil else { return }
    }
  }
  /// What the server should hear now.
  private func next() -> HomeBook.Said? {
    guard let book = try? watch.records.read(), let said = book.now else { return nil }
    guard said.word == book.told?.word, said.home == book.told?.home else { return said }
    // Nothing has to be kept up of a phone that says nothing.
    guard said.word != .unknown, let told = book.told,
      now().timeIntervalSince(told.at) >= Self.again
    else { return nil }
    return HomeBook.Said(said.word, at: now(), home: said.home)
  }
}
