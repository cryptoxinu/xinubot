import DaemonHost
import Foundation
import HelperCore

/// Puts the app together from its real parts. A lane that owns a namespace adds its handler here.
struct Assembly {
  let model: HostModel
  /// Held for as long as the app runs.
  let offers: OfferService?
  let config: HostConfig

  /// What lies outside the app: the Keychain, the data folder and the Mac.
  struct Outside {
    var vault: any SecretVault
    var storage: any StateStorage
    var data = DataRoot.folder
    var commands: any CommandRunner = SystemCommands()
    var launchd: any Launchd = SystemLaunchd()
    /// Nil for a service without a name.
    var offerService: String?

    init(vault: any SecretVault, storage: any StateStorage) {
      self.vault = vault
      self.storage = storage
    }
    init(_ config: HostConfig) {
      self.init(
        vault: KeychainVault(service: config.hostId),
        storage: KeychainVault(service: "\(config.hostId).state"))
      offerService = config.offerService
    }
  }

  @MainActor
  init(config: HostConfig, bundle: Bundle = .main, outside: Outside) throws {
    self.config = config
    let state = try StateBox(storage: outside.storage)
    let mac = ThisMac(dataFolder: .homeDirectory)
    let (clock, commands, code) = (SystemClock(), outside.commands, SystemCodeCheck())
    let (permissions, notices) = (SystemPermissions(), SystemNotices())
    let data = outside.data
    let files = DaemonFiles(folder: bundle.resourceURL!.appending(path: "daemon"))
    let path = { @Sendable (url: URL) in url.path(percentEncoded: false) }
    let posture = Posture(
      commands: commands, home: path(.homeDirectory),
      privateFolders: [path(data), path(data.appending(path: "run"))],
      programs: [
        (bundle.bundlePath as NSString).deletingLastPathComponent, path(bundle.bundleURL),
        path(files.folder), files.runtime, files.script,
      ],
      browsers: HostConfig.browserPaths, administrators: { state.now.administrators })
    let profile = bundle.bundleURL.appending(path: "Contents/embedded.provisionprofile")
    let monitor = HealthMonitor(
      state: state, posture: posture, commands: commands, permissions: permissions, mac: mac,
      clock: clock, version: config.version, port: config.port,
      enteredName: { HostConfig.enteredName },
      profile: { try? Data(contentsOf: profile) })
    let handlers: [String: any NamespaceHandling] = [
      "vault": VaultSealer(
        host: EnclaveHostKey(vault: outside.vault), vault: outside.vault, clock: clock)
    ]
    let (secrets, run) = (Secrets(vault: outside.vault), RunFolder(data: data))
    let link = LinkKeeper(
      .init(
        program: path(bundle.bundleURL.appending(path: "Contents/MacOS/xinu-link")), data: data,
        isOurs: { code.isSigned(path(bundle.bundleURL), by: config.host) }, state: state,
        secrets: secrets, commands: commands, run: run, table: SystemProcesses(), clock: clock))
    let service = HelperService(
      .init(
        state: state, secrets: secrets, mac: mac, sleep: SystemSleepBlock(),
        notices: notices, prompts: OwnerWindow(), permissions: permissions, clock: clock,
        appVersion: config.version, posture: { monitor.postureRows() },
        dates: { monitor.dateRows() }, wantsEnclave: true, handlers: handlers,
        admit: { await link.admit($0) }, place: { try link.place() }))
    let log = DaemonLog(folder: data.appending(path: "logs"))
    let plan = { @Sendable in
      LaunchPlan(
        files: files, data: data,
        // With the link in the build no port of this Mac is open any more (R-351).
        address: link.isBuilt ? nil : monitor.addressForStart())
    }
    let core = HostCore(
      .init(
        service: service, monitor: monitor, state: state, clock: clock, run: run,
        table: SystemProcesses(), launchd: outside.launchd,
        launcher: Launcher(plan: plan, log: { log.write($0) }),
        isOurs: {
          StartGate.isDaemonOurs(
            path: path(bundle.bundleURL), files: files, config: config, code: code)
        }, notices: notices, labels: [config.agentLabel], link: link))
    let watch = DaemonWatch(
      .init(
        core: core, bell: AlarmBell(state: state, secrets: secrets, clock: clock),
        notes: WatchNotes(logs: data.appending(path: "logs"), commands: commands),
        ports: OpenPorts(run: run, commands: commands), notices: notices, clock: clock))
    model = HostModel(core: core, watch: watch, available: Set(handlers.keys))
    offers = OfferService(
      service: outside.offerService, peer: config.client.requirement,
      client: HostConfig.clientPath(beside: bundle.bundlePath),
      take: { offer, secret in
        guard let daemon = try? core.daemon() else { return .refused }
        return await service.offers.take(offer, secret: secret, daemon: daemon)
      })
  }
}
