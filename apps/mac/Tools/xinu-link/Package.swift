// swift-tools-version: 6.4
import PackageDescription

let package = Package(
  name: "LinkProgram",
  platforms: [.macOS("27.0")],
  products: [.library(name: "LinkProgram", targets: ["LinkProgram"])],
  dependencies: [
    .package(path: "../../../shared/Packages/XinuLink"),
    .package(path: "../../../shared/Packages/XinuPlatform"),
    .package(path: "../../../shared/Packages/XinuProtocol"),
    .package(path: "../../../shared/Packages/XinuSecurity"),
    .package(path: "../../../shared/Packages/XinuStore"),
    .package(path: "../../../shared/Packages/XinuSync"),
    .package(path: "../../Packages/DaemonHost"),
    .package(path: "../../Packages/HelperCore"),
  ],
  targets: [
    .target(
      name: "LinkProgram",
      dependencies: [
        .product(name: "LinkCore", package: "XinuLink"),
        .product(name: "LinkReal", package: "XinuLink"),
        .product(name: "XinuProtocol", package: "XinuProtocol"),
        .product(name: "XinuSigning", package: "XinuProtocol"),
      ]),
    // Xcode builds the same file as the tool inside Xinu Host. Here it is built for the tests, which start it. It has a
    // name of its own, because Xcode puts both into one folder.
    .executableTarget(
      name: "xinu-link-alone", dependencies: ["LinkProgram"], path: "Sources/xinu-link"),
    .testTarget(
      name: "LinkProgramTests",
      dependencies: [
        "LinkProgram", "xinu-link-alone", .product(name: "LinkReal", package: "XinuLink"),
        .product(name: "XinuLink", package: "XinuLink"),
        .product(name: "XinuPlatform", package: "XinuPlatform"),
        .product(name: "XinuSecurity", package: "XinuSecurity"),
        .product(name: "XinuStore", package: "XinuStore"),
        .product(name: "XinuSync", package: "XinuSync"),
        .product(name: "DaemonHost", package: "DaemonHost"),
        .product(name: "HelperCore", package: "HelperCore"),
        .product(name: "HelperTestSupport", package: "HelperCore"),
      ]),
  ],
  swiftLanguageModes: [.v6]
)
