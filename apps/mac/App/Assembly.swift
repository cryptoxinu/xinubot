import AppKit
import Backup
import DaemonHost
import Docs
import Foundation
import GuestCore
import HelperCore
import Installations
import LentMac
import PermissionGuide
import Placer
import ServiceManagement

/// Puts the app together from its real parts. A lane that owns a namespace adds its handler here.
struct Assembly {
  let model: HostModel
  let guide: GuideModel
  /// Held for as long as the app runs.
  let offers: OfferService?
  /// Changes the build, and judges one that was just put in place.
  let builds: BuildSwitch
  let config: HostConfig

  /// What lies outside the app: the Keychain, the data folder and the Mac.
  struct Outside {
    var vault: any SecretVault
    var storage: any StateStorage
    var data = DataRoot.folder
    var place: any PlaceMemory = PlaceSetting()
    var commands: any CommandRunner = SystemCommands()
    var launchd: any Launchd = SystemLaunchd()
    /// Nil for a service without a name.
    var offerService: String?
    var placer: any Placing = NoPlacer()
    /// The records of a host that carries installations of other people, and the volume that is open for this account.
    var host = HostPaths.standard
    var volume: @Sendable () -> String? = { DataVolume()?.identity }
    /// Whether macOS starts this app at login: the login item is allowed, and launchd has its job.
    var startsAtLogin: @Sendable () async -> Bool = { false }
    /// Ends this app, whose build is about to be another one.
    var leave: @Sendable () async -> Void = {}

    init(vault: any SecretVault, storage: any StateStorage) {
      self.vault = vault
      self.storage = storage
    }
    init(_ config: HostConfig) {
      self.init(
        vault: KeychainVault(service: config.hostId),
        storage: KeychainVault(service: "\(config.hostId).state"))
      offerService = config.offerService
      placer =
        PlacerClient(
          service: config.placeService, requirement: config.place.requirement, clock: SystemClock())
        ?? NoPlacer()
      startsAtLogin = { [launchd] in
        let login = LoginStart(
          label: config.agentLabel, isHosted: HostConfig.isHostedCopy, launchd: launchd)
        guard await login.status() == .enabled else { return false }
        // Launchd that does not answer now is asked again by the one who puts the build in place.
        return await launchd.isLoaded(config.agentLabel) != false
      }
      leave = { await MainActor.run { NSApp.terminate(nil) } }
    }
  }

  @MainActor
  init(config: HostConfig, bundle: Bundle = .main, outside: Outside) throws {
    self.config = config
    let state = try StateBox(storage: outside.storage)
    // Before anything is written: whose installation this is, or a fault that keeps it from starting (R-242).
    let installation = try ThisInstallation.find(
      state: state, volume: outside.volume(), paths: outside.host)
    if let why = installation.rests(now: SystemClock().millis()) {
      throw StartHold.Resting(why: why)
    }
    let (clock, commands, code) = (SystemClock(), outside.commands, SystemCodeCheck())
    let (permissions, notices) = (SystemPermissions(), SystemNotices())
    let data = outside.data
    let mac = ThisMac(dataFolder: data)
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
      profile: { try? Data(contentsOf: profile) }, installation: installation)
    // One key, so that what the vault says and what the code of a pairing names come from the same.
    let signer = EnclaveHostSigner(vault: outside.vault)
    let (secrets, run) = (Secrets(vault: outside.vault), RunFolder(data: data))
    let log = DaemonLog(folder: data.appending(path: "logs"))
    let isOurs = { @Sendable in
      StartGate.isDaemonOurs(path: path(bundle.bundleURL), files: files, config: config, code: code)
    }
    // The profile waits for what is measured at the server (L92j), and without one the program is never started. The network
    // is read from the same day on: until then this Mac says that it knows none, so nobody can turn on a house that would
    // not start.
    let housePlan: LaunchPlan? = nil
    let reader: any NetworkReading = housePlan == nil ? NoNetwork() : SystemNetwork()
    let network = NetworkWatch(reader, key: { try secrets.networkKey() }, clock: clock)
    let house = HouseKeeper(
      .init(
        plan: { housePlan }, isOurs: isOurs, secrets: secrets, run: run, table: SystemProcesses(),
        clock: clock, network: { network.now() }, approvals: { HouseApprovals(state.now) },
        log: { log.write($0) }))
    state.onChange { Task { await house.approvalsChanged() } }
    // Off until the sitting of E25 has said yes three times (`L92-near-seam.md`). It needs the network read as well. On the
    // day it is turned on: a switch of its own, so that a release can take it back alone, and its file among those that
    // `isOurs` checks.
    let near = NearKeeper(
      .init(
        plan: { _ in nil }, isOurs: isOurs, run: run, table: SystemProcesses(), clock: clock,
        network: { network.now() }, log: { log.write($0) }))
    // The paired helper uses the bundled house program with a profile confined to its own folder.
    let helperData = data.appending(path: "helper")
    let account = data.deletingLastPathComponent()
    let lent =
      LentWork.isOpen
      ? LentWork(
        .init(
          system: ThisDesk(), places: ThesePlaces(), screen: ThisScreen(), input: ThisInput(),
          never: NeverLent(ours: [config.hostId, config.clientId]), clock: clock),
        folders: .init(
          home: path(.homeDirectory), closed: [path(account)],
          scraps: data.appending(path: "helper/scraps")), sign: LentBanner(), clock: clock)
      : nil
    let helper =
      HelperDesk.isOpen
      ? HelperDesk(
        config: config,
        house: HelperHouse(
          data: helperData,
          vault: KeychainVault(service: "\(HelperDesk.service(config)).house"),
          plan: { try LaunchPlan.helperHouse(files: files, data: helperData) }, isOurs: isOurs,
          run: run, table: SystemProcesses(), clock: clock,
          network: SystemNetwork(), log: { log.write($0) }),
        lent: lent)
      : nil
    let vault = VaultSealer(
      host: EnclaveHostKey(vault: outside.vault), vault: outside.vault, state: state, clock: clock,
      signer: signer)
    let kit = GuestKit(
      program: bundle.bundleURL.appending(path: "Contents/MacOS/xinu-guest"),
      scripts: bundle.resourceURL!.appending(path: "GuestKit"),
      isOurs: { code.isSigned(path(bundle.bundleURL), by: config.host) },
      temporary: data.appending(path: "tmp"))
    let machine = MachineKeeper(
      .init(
        program: path(bundle.bundleURL.appending(path: "Contents/MacOS/xinu-vm")), data: data,
        isOurs: { code.isSigned(path(bundle.bundleURL), by: config.host) }, run: run,
        table: SystemProcesses(), clock: clock, kit: { await kit.disk(in: $0) },
        keepLogin: { try secrets.keepGuestLogin(of: $0, $1) },
        host: { installation.host(now: clock.millis()) }, log: { log.write($0) }))
    let ownersCopy = OwnersCopy()
    let store = TextStore(clock: clock)
    let texts = TextProof(state: state, store: store, app: SystemMessages(), mac: mac)
    let handlers: [String: any NamespaceHandling] = [
      "files": ChosenFolders(state: state),
      "apple.messages": TextDesk(
        state: state, store: store, proof: texts, mac: mac, vault: vault),
      "house": house, "near": near,
      "backup": BackupNamespace(memory: outside.place, data: data, back: ownersCopy),
      "vm": machine,
      "docs": DocsDesk(
        data: data, tool: path(bundle.bundleURL.appending(path: "Contents/MacOS/xinu-docs")),
        clock: clock),
      "media": MediaDesk(
        data: data, tool: path(bundle.bundleURL.appending(path: "Contents/MacOS/xinu-media"))),
      "vault": vault, "cred": LoginDesk(state: state, vault: vault, clock: clock),
    ]
    let link = LinkKeeper(
      .init(
        program: path(bundle.bundleURL.appending(path: "Contents/MacOS/xinu-link")), data: data,
        isOurs: { code.isSigned(path(bundle.bundleURL), by: config.host) }, state: state,
        secrets: secrets, commands: commands, run: run, table: SystemProcesses(), clock: clock))
    let tryBuild = data.appending(path: "try/build")
    // A build is checked file by file, which takes minutes.
    let patient = SystemCommands(patience: 8 * 60)
    let layer = SystemBuildCheck(team: config.team, bundleId: config.hostId, commands: patient).map
    {
      TryBuild(app: bundle.bundleURL, folder: tryBuild, check: $0, commands: patient)
    }
    if let layer { Task { await layer.tidy() } }
    let desk = UpdateDesk(
      .init(
        state: state, placer: outside.placer, clock: clock, version: config.version,
        bundleId: config.hostId, repository: config.repository,
        staging: data.appending(path: "update/staging"), tryBuild: tryBuild, layer: layer,
        startsAtLogin: outside.startsAtLogin, isHosted: installation.isHosted))
    let readiness = Readiness(commands: commands, lidClosed: { mac.session().lidClosed })
    let service = HelperService(
      .init(
        state: state, secrets: secrets, mac: mac, sleep: SystemSleepBlock(),
        notices: notices, prompts: OwnerWindow(), permissions: permissions, clock: clock,
        appVersion: config.version, posture: { monitor.postureRows() },
        dates: { monitor.dateRows() }, wantsEnclave: true, handlers: handlers,
        updates: desk, admit: { await link.admit($0) }, place: { try link.place() },
        dial: { try await link.dial($0) },
        signer: signer, network: { network.seen() },
        readiness: { await readiness.read() }, power: SystemPower(), texts: texts,
        installation: installation))
    let plan = { @Sendable rescues in
      LaunchPlan(
        files: files, data: data,
        // With the link in the build no port of this Mac is open any more (R-351).
        address: link.isBuilt ? nil : monitor.addressForStart(), rescues: rescues)
    }
    let restore = RestoreFiles(data: data)
    let aside = Aside(data: data, service: service, memory: outside.place)
    // What does not work now is tried again at the next start of the app.
    try? service.tidyKeys()
    let core = HostCore(
      .init(
        service: service, monitor: monitor, state: state, clock: clock, run: run,
        table: SystemProcesses(), launchd: outside.launchd,
        launcher: Launcher(plan: plan, log: { log.write($0) }),
        isOurs: isOurs, notices: notices, labels: [config.agentLabel],
        restore: .init(
          isUnderWay: { restore.isUnderWay }, holdsBuild: { restore.holdsBuild },
          staysDown: { restore.reasonToStay() }, beforeStart: { aside.reasonNotToStart() }),
        link: link, house: house, near: near, network: network, machine: machine))
    builds = BuildSwitch(
      core: core, placer: outside.placer, clock: clock, version: config.version,
      wayBack: { [kept = data.appending(path: "update/kept.json")] in .init(kept) },
      leave: outside.leave)
    let builds = builds
    desk.changes { change in Task { await builds.make(change) } }
    let watch = DaemonWatch(
      .init(
        core: core, bell: AlarmBell(state: state, secrets: secrets, clock: clock),
        notes: WatchNotes(logs: data.appending(path: "logs"), commands: commands),
        ports: OpenPorts(run: run, commands: commands), notices: notices, clock: clock))
    let backups = BackupParts(
      service: service, memory: outside.place, control: CoreControl(core: core), clock: clock,
      data: data)
    ownersCopy.connect(backups)
    let backup = BackupModel(backups)
    let exports = ExportFlow(
      opener: ExportOpener(
        runtime: files.runtime, program: files.opener, isWhole: { files.areIntact() }),
      clock: clock)
    let model = HostModel(
      core: core, watch: watch, backup: backup, ownersCopy: ownersCopy, exports: exports,
      mac: OwnMacModel(.init(core: core, service: service, machine: machine)),
      login: LoginStart(
        label: config.agentLabel, isHosted: installation.isHosted, launchd: outside.launchd),
      helper: helper)
    self.model = model
    var installed = Set(handlers.keys)
    // No row for `Switches.textGrants`: every text is signed (R-668), so there is nothing that it could allow.
    installed.insert(Switches.texting)
    let switches = service.switches
    let isJob = ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == config.agentLabel
    guide = GuideModel(
      .standard(agentFile: HostConfig.agentFile, permissions: permissions), installed: installed,
      .init(
        load: { HostConfig.guideMemory }, save: { HostConfig.guideMemory = $0 },
        isOn: switches.isOn, turnOn: switches.turnOn,
        turnOff: { [weak model] in try await model?.turnOff($0) ?? false }, clock: clock,
        comesBack: { isJob }, restart: { [weak model] in await model?.leaveForNewStart() }))
    offers = OfferService(
      service: outside.offerService, peer: config.client.requirement,
      client: HostConfig.clientPath(beside: bundle.bundlePath),
      take: { offer, secret, tell in
        guard let daemon = try? core.daemon() else { return .refused }
        return await service.offers.take(offer, secret: secret, daemon: daemon, tell: tell)
      }, answered: { await service.offers.answered($0) })
  }
}

/// The daemon in the hands of a restore.
struct CoreControl: DaemonControl {
  let core: HostCore

  func whileStopped(_ work: @escaping @Sendable () throws -> Void) async throws -> Bool {
    try await core.whileStopped(work)
  }
  func standsStill() async -> String? { await core.standsStill() }
  func start() async { await core.supervisor.start() }
  func daemon() throws -> any DaemonCalling { try core.daemon() }
}
