import Darwin
import Foundation

/// One process, by what stays true of it.
struct WorkProcess: Hashable, Sendable {
  let pid: pid_t
  /// When it began, in microseconds. The same number with another beginning is another process.
  let began: UInt64
}

/// The processes of one account as macOS lists them.
enum WorkProcesses {
  struct Found: Sendable {
    let id: WorkProcess
    let parent: pid_t
    let session: pid_t
    let name: String
    let stopped: Bool
  }

  static func all(of uid: uid_t) -> [Found] {
    let size = Int(proc_listpids(UInt32(PROC_UID_ONLY), uid, nil, 0))
    guard size > 0 else { return [] }
    let step = MemoryLayout<pid_t>.stride
    var pids = [pid_t](repeating: 0, count: size / step + 64)
    let got = Int(proc_listpids(UInt32(PROC_UID_ONLY), uid, &pids, Int32(pids.count * step)))
    return pids.prefix(max(0, got) / step).compactMap(find)
  }

  static func find(_ pid: pid_t) -> Found? {
    var about = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    guard pid > 1, proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &about, size) == size,
      about.pbi_status != UInt32(SZOMB)
    else { return nil }
    let name = withUnsafeBytes(of: about.pbi_comm) {
      String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self)
    }
    return Found(
      id: WorkProcess(
        pid: pid, began: about.pbi_start_tvsec * 1_000_000 + about.pbi_start_tvusec),
      parent: pid_t(about.pbi_ppid), session: getsid(pid), name: name,
      stopped: about.pbi_status == UInt32(SSTOP))
  }

  /// What of these belongs to a job: its session, what was known of it before, and whatever they have started.
  static func members(of session: pid_t, known: Set<WorkProcess>, in all: [Found]) -> [Found] {
    var mine = all.filter { $0.session == session || known.contains($0.id) }
    var ids = Set(mine.map(\.id.pid))
    while true {
      let more = all.filter { !ids.contains($0.id.pid) && ids.contains($0.parent) }
      if more.isEmpty { return mine }
      mine += more
      ids.formUnion(more.map(\.id.pid))
    }
  }

  static func memory(of all: [Found]) -> UInt64 {
    all.reduce(0) { sum, one in
      var use = rusage_info_v4()
      let isThere = withUnsafeMutablePointer(to: &use) {
        $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
          proc_pid_rusage(one.id.pid, RUSAGE_INFO_V4, $0) == 0
        }
      }
      return isThere ? sum + use.ri_phys_footprint : sum
    }
  }

  /// Only to the one that is meant.
  static func signal(_ all: [Found], _ number: Int32) {
    for one in all where find(one.id.pid)?.id == one.id { kill(one.id.pid, number) }
  }
}

/// Whose end a connection on the loopback is.
enum LoopbackOwner {
  /// True: some other account than `uid` holds the end at `port`. False also when nobody can be found.
  static func isOther(than uid: uid_t, port: UInt16) -> Bool {
    let step = MemoryLayout<pid_t>.stride
    let size = Int(proc_listpids(UInt32(PROC_ALL_PIDS), 0, nil, 0))
    guard size > 0 else { return false }
    var pids = [pid_t](repeating: 0, count: size / step + 64)
    let got = Int(proc_listpids(UInt32(PROC_ALL_PIDS), 0, &pids, Int32(pids.count * step)))
    for pid in pids.prefix(max(0, got) / step) where pid > 1 && holds(pid, port) {
      return owner(of: pid).map { $0 != uid } ?? false
    }
    return false
  }

  static func owner(of pid: pid_t) -> uid_t? {
    var about = proc_bsdinfo()
    let size = Int32(MemoryLayout<proc_bsdinfo>.size)
    return proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &about, size) == size ? about.pbi_uid : nil
  }

  private static func holds(_ pid: pid_t, _ port: UInt16) -> Bool {
    let size = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
    guard size > 0 else { return false }
    let step = MemoryLayout<proc_fdinfo>.stride
    var ends = [proc_fdinfo](repeating: proc_fdinfo(), count: Int(size) / step + 8)
    let got = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, &ends, Int32(ends.count * step))
    for end in ends.prefix(max(0, Int(got)) / step)
    where end.proc_fdtype == UInt32(PROX_FDTYPE_SOCKET) {
      var about = socket_fdinfo()
      let whole = Int32(MemoryLayout<socket_fdinfo>.size)
      guard proc_pidfdinfo(pid, end.proc_fd, PROC_PIDFDSOCKETINFO, &about, whole) == whole,
        about.psi.soi_kind == Int32(SOCKINFO_TCP)
      else { continue }
      let local = about.psi.soi_proto.pri_tcp.tcpsi_ini.insi_lport
      let far = about.psi.soi_proto.pri_tcp.tcpsi_ini.insi_fport
      if UInt16(truncatingIfNeeded: local).byteSwapped == port, far != 0 { return true }
    }
    return false
  }
}
