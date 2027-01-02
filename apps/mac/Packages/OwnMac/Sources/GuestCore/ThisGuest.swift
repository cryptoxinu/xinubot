import Darwin
import Foundation
import MacCore
import SystemConfiguration

/// The macOS of the guest. The helper runs in it as root, started by launchd, whether or not somebody is signed in.
public struct ThisGuest: GuestSystem {
  /// The guest's disk, without the read-only system.
  private static let disk = "/System/Volumes/Data"
  /// Smaller jumps of the clock are not worth one.
  private static let near = 100

  public init() {}

  /// The helper would shut down the Mac it runs on, so it runs in a virtual one alone.
  public static var isVirtual: Bool { number("kern.hv_vmm_present") == 1 }

  public var os: String {
    let v = ProcessInfo.processInfo.operatingSystemVersion
    return "\(v.majorVersion).\(v.minorVersion).\(v.patchVersion)"
  }

  public func now() -> Int {
    var time = timeval()
    gettimeofday(&time, nil)
    return time.tv_sec * 1000 + Int(time.tv_usec) / 1000
  }

  public func setClock(_ now: Int) {
    guard now > 0, abs(now - self.now()) > Self.near else { return }
    var time = timeval(tv_sec: now / 1000, tv_usec: suseconds_t(now % 1000 * 1000))
    settimeofday(&time, nil)
  }

  /// The desktop is there once the Dock and the Finder of whoever sits at the screen run.
  public func session() -> (isSignedIn: Bool, hasDesktop: Bool) {
    var account: uid_t = 0
    let name = SCDynamicStoreCopyConsoleUser(nil, &account, nil) as String?
    guard let name, name != "loginwindow", account >= 500 else { return (false, false) }
    return (true, Set(["Dock", "Finder"]).isSubset(of: Self.programs(of: account)))
  }

  public func inside() -> Inside? {
    let level: Inside.Level
    switch Self.number("kern.memorystatus_vm_pressure_level") {
    case 1: level = .normal
    case 2: level = .warn
    case 4: level = .critical
    default: return nil
    }
    var (swap, size) = (xsw_usage(), MemoryLayout<xsw_usage>.size)
    var free = statfs()
    guard sysctlbyname("vm.swapusage", &swap, &size, nil, 0) == 0, statfs(Self.disk, &free) == 0
    else { return nil }
    return Inside(
      level: level, swap: Int(clamping: swap.xsu_used),
      diskFree: Int(clamping: free.f_bavail) * Int(free.f_bsize))
  }

  public func shutDown() {
    let order = Process()
    order.executableURL = URL(filePath: "/sbin/shutdown")
    order.arguments = ["-h", "now"]
    // When it cannot be asked for, the host ends the guest a minute later.
    try? order.run()
  }

  /// Where the installer of the read-only disk puts it, and where launchd starts it.
  private static let home = URL(filePath: "/usr/local/libexec", directoryHint: .isDirectory)

  /// This program, where launchd starts it.
  public static var program: String {
    home.appending(path: HelperKit.program).path(percentEncoded: false)
  }

  public func replaceHelper() {
    let change = HelperChange(
      of: URL(filePath: HelperKit.inGuest), to: Self.home.appending(path: HelperKit.program),
      beside: Self.home.appending(path: ".\(HelperKit.program).new"))
    // launchd starts the new one.
    if change.make() { exit(0) }
  }

  private static func number(_ name: String) -> Int32? {
    var (value, size) = (Int32(0), MemoryLayout<Int32>.size)
    return sysctlbyname(name, &value, &size, nil, 0) == 0 ? value : nil
  }

  private static func programs(of account: uid_t) -> Set<String> {
    var (what, size) = ([CTL_KERN, KERN_PROC, KERN_PROC_UID, Int32(account)], 0)
    guard sysctl(&what, 4, nil, &size, nil, 0) == 0 else { return [] }
    // A few may start in between.
    let step = MemoryLayout<kinfo_proc>.stride
    var all = [kinfo_proc](repeating: kinfo_proc(), count: size / step + 32)
    size = all.count * step
    guard sysctl(&what, 4, &all, &size, nil, 0) == 0 else { return [] }
    return Set(
      all.prefix(size / step).map { one in
        withUnsafeBytes(of: one.kp_proc.p_comm) {
          String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
        }
      })
  }
}
