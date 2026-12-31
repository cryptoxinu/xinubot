import Foundation
import XinuProtocol

/// One line from Xinu Host to `xinu-link`. The first one is `start`; without it nothing happens (contracts, 13.18).
public struct LinkOrder: Codable, Sendable, Equatable {
  public struct Start: Codable, Sendable, Equatable {
    /// The host's link key, 32 bytes as base64url. It comes here and in no file, argument or variable.
    public var key: String
    /// The two sockets of the daemon.
    public var gateway: String
    public var pairing: String

    public init(key: String, gateway: String, pairing: String) {
      self.key = key
      self.gateway = gateway
      self.pairing = pairing
    }
  }
  /// Asks whether another relay leads to this host, as a stranger would find out.
  public struct Probe: Codable, Sendable, Equatable {
    public var n: Int
    public var relay: LinkRelay

    public init(n: Int, relay: LinkRelay) {
      self.n = n
      self.relay = relay
    }
  }

  /// Dials a new Mac, whose key is in `offered` of the list. It is joined to the pairing routes and to nothing else.
  public struct Dial: Codable, Sendable, Equatable {
    public var n: Int
    public var to: OfferedLink

    public init(n: Int, to: OfferedLink) {
      self.n = n
      self.to = to
    }
  }

  public var start: Start?
  /// The whole list of who may call.
  public var allow: LinkAdmitParams?
  /// The free relays on which the host is from now on. Ours comes with the list, in `allow.own`.
  public var relays: [LinkRelay]?
  public var probe: Probe?
  /// Asks for the free relay of the maker's list that answers first. Xinu Host keeps the answer and gives it from then
  /// on as one of the `relays`. Where the present one was gone for ten minutes, the answer comes without the question.
  public var choose: Bool?
  public var dial: Dial?

  public init(
    start: Start? = nil, allow: LinkAdmitParams? = nil, relays: [LinkRelay]? = nil,
    probe: Probe? = nil, choose: Bool? = nil, dial: Dial? = nil
  ) {
    self.start = start
    self.allow = allow
    self.relays = relays
    self.probe = probe
    self.choose = choose
    self.dial = dial
  }
}

/// One line from `xinu-link` to Xinu Host. It holds no address but that of a free relay, and no key but
/// the host's own public one.
public struct LinkReport: Codable, Sendable, Equatable {
  public struct Ready: Codable, Sendable, Equatable {
    public var id: LinkKey
    public init(id: LinkKey) { self.id = id }
  }
  public struct State: Codable, Sendable, Equatable {
    /// Whether the relay of that kind has this host on its list. Nil without such a relay.
    public var own: Bool?
    public var free: Bool?
    /// Connections that are open now.
    public var open: Int
    /// Our relay did not take the list of who may use it.
    public var refused: Bool?
    /// It did not because of the time in the list.
    public var clockOff: Bool?

    public init(
      own: Bool? = nil, free: Bool? = nil, open: Int = 0, refused: Bool? = nil,
      clockOff: Bool? = nil
    ) {
      self.own = own
      self.free = free
      self.open = open
      self.refused = refused
      self.clockOff = clockOff
    }
  }
  public struct Counts: Codable, Sendable, Equatable {
    public var joined: Int
    public var refused: Int
    /// Lines that the library wrote by itself. What they said is thrown away (rule 12).
    public var words: Int

    public init(joined: Int = 0, refused: Int = 0, words: Int = 0) {
      self.joined = joined
      self.refused = refused
      self.words = words
    }
  }
  /// The answer to a `probe`, and to a `dial`.
  public struct Probed: Codable, Sendable, Equatable {
    public var n: Int
    public var answers: Bool

    public init(n: Int, answers: Bool) {
      self.n = n
      self.answers = answers
    }
  }

  public var ready: Ready?
  public var state: State?
  public var counts: Counts?
  public var probed: Probed?
  public var dialled: Probed?
  /// The answer to `choose`. It is one of the addresses that everybody knows, and not one of the owner's.
  public var chosen: LinkRelay?
  /// What our relay has sent this month, whenever that says something new.
  public var month: LinkMonth?
  /// The address of the relay that `month` is of. It may be another one by the time that this is read.
  public var monthOf: String?
  /// Written every `pace` seconds, so that Xinu Host can tell a program that hangs from one that has nothing to say.
  public var alive: Bool?

  public static let pace: Double = 10

  public init(
    ready: Ready? = nil, state: State? = nil, counts: Counts? = nil, probed: Probed? = nil,
    dialled: Probed? = nil, chosen: LinkRelay? = nil, month: LinkMonth? = nil,
    monthOf: String? = nil, alive: Bool? = nil
  ) {
    self.ready = ready
    self.state = state
    self.counts = counts
    self.probed = probed
    self.dialled = dialled
    self.chosen = chosen
    self.month = month
    self.monthOf = monthOf
    self.alive = alive
  }
}

/// How `xinu-link` ends, as Xinu Host reads it.
public enum LinkExit {
  /// Its input was closed.
  public static let done: Int32 = 0
  /// A line that it does not know, or a key that is none.
  public static let badOrder: Int32 = 64
  /// This build has no library for the link.
  public static let notBuilt: Int32 = 69
  /// It was started outside its sandbox, and has reached for nothing.
  public static let blocked: Int32 = 77
  /// Asks whether this build has the library: 0 or `notBuilt`.
  public static let check = "--check"
}

extension LinkRelay {
  /// One that a new device has named in its signed offer.
  public init(_ offered: OfferedRelay) {
    self.init(kind: .init(rawValue: offered.kind.rawValue), url: offered.url)
  }
}
