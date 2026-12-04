import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const iosDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BUNDLE_ID = "com.silverhand.ios";
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const TEAM_ID_PATTERN = /^[A-Z0-9]{10}$/;
const SPM_STAMP_FILE = ".resolved-sha256";
const SPM_MANIFEST_PATHS = [
  "ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved",
  "ios/App/CapApp-SPM/Package.swift",
  "native/Package.swift",
];

export function runOptions(args, env = {}) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      id: { type: "string" },
      configuration: { type: "string" },
      "swift-only": { type: "boolean", default: false },
      "no-launch": { type: "boolean", default: false },
      team: { type: "string" },
      "bundle-id": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    return { help: true };
  }

  if (positionals.length !== 1 || (positionals[0] !== "sim" && positionals[0] !== "device")) {
    throw new Error('Specify target mode: "sim" or "device" (pass --help for usage).');
  }

  const mode = positionals[0];
  const defaultConfiguration = mode === "sim" ? "Debug" : "Release";
  const configuration = values.configuration ?? defaultConfiguration;
  if (configuration !== "Debug" && configuration !== "Release") {
    throw new Error('--configuration must be "Debug" or "Release".');
  }

  if (mode === "sim" && values.team !== undefined) {
    throw new Error(
      "--team only applies to physical device builds (simulator uses ad-hoc signing).",
    );
  }

  const rawTeam = mode === "device" ? (values.team ?? env.DEVELOPMENT_TEAM?.trim()) : undefined;
  const team = rawTeam || undefined;
  if (team !== undefined && !TEAM_ID_PATTERN.test(team)) {
    throw new Error("--team must be a 10-character Apple Team ID (for example G6R45TZYFC).");
  }

  const explicitBundleId = values["bundle-id"] ?? env.PRODUCT_BUNDLE_IDENTIFIER?.trim();
  const bundleIdExplicit = Boolean(explicitBundleId);
  const bundleId = explicitBundleId || DEFAULT_BUNDLE_ID;
  if (!BUNDLE_ID_PATTERN.test(bundleId)) {
    throw new Error(`Invalid bundle identifier "${bundleId}".`);
  }

  const id = values.id?.trim() || undefined;
  if (values.id !== undefined && !id) {
    throw new Error("--id must not be empty.");
  }

  return {
    help: false,
    mode,
    id,
    configuration,
    swiftOnly: values["swift-only"],
    noLaunch: values["no-launch"],
    team,
    bundleId,
    bundleIdExplicit,
  };
}

function isPhysicalDeviceReachable(device) {
  const connState = device.properties?.connection?.state;
  const tunnelState = device.connectionProperties?.tunnelState;
  const transport =
    device.properties?.connection?.transportType ?? device.connectionProperties?.transportType;

  if (connState === "unavailable" || tunnelState === "unavailable") {
    return false;
  }
  if (connState === "connected" || connState === "available") {
    return true;
  }
  if (tunnelState === "connected" || tunnelState === "connecting") {
    return true;
  }
  return Boolean(transport);
}

function matchCandidate(candidates, query, fields) {
  const exact = candidates.filter((item) => {
    return fields.some((field) => item[field] && item[field] === query);
  });
  if (exact.length > 0) {
    return exact;
  }
  const lowered = query.toLowerCase();
  return candidates.filter((item) => {
    return fields.some((field) => item[field] && item[field].toLowerCase() === lowered);
  });
}

export function selectPhysicalDevice(devicectlJson, query) {
  const rawDevices = devicectlJson?.result?.devices ?? [];
  const physicalDevices = [];

  for (const entry of rawDevices) {
    const hardware = entry.properties?.hardware ?? entry.hardwareProperties;
    if (hardware?.platform !== "iOS" || hardware?.reality !== "physical") {
      continue;
    }
    const connection = entry.properties?.connection ?? entry.connectionProperties;
    const state = entry.properties?.state ?? entry.deviceProperties;
    const udid = hardware.udid ?? entry.identifier;
    if (!udid) {
      continue;
    }
    physicalDevices.push({
      udid,
      identifier: entry.identifier ?? udid,
      name: state?.name ?? hardware.marketingName ?? "iPhone",
      marketingName: hardware.marketingName ?? "",
      paired: connection?.pairingState === "paired",
      reachable: isPhysicalDeviceReachable(entry),
    });
  }

  const available = physicalDevices.filter((device) => device.paired && device.reachable);
  const matchFields = ["udid", "identifier", "name", "marketingName"];

  if (query) {
    const matchedAvailable = matchCandidate(available, query, matchFields);
    if (matchedAvailable.length === 1) {
      return matchedAvailable[0];
    }
    if (matchedAvailable.length > 1) {
      const list = matchedAvailable
        .map(
          (device) => `  - ${device.name} (${device.marketingName || "iOS"}, udid=${device.udid})`,
        )
        .join("\n");
      throw new Error(
        `Multiple connected physical devices matched "${query}"; pass an exact UDID:\n${list}`,
      );
    }

    const matchedOffline = matchCandidate(physicalDevices, query, matchFields);
    if (matchedOffline.length > 0) {
      const target = matchedOffline[0];
      throw new Error(
        `Physical device "${target.name}" (${target.udid}) is paired but currently unavailable. Connect it via USB or Wi-Fi and retry.`,
      );
    }

    if (available.length === 0) {
      throw new Error(`No connected physical iOS device matched "${query}" (none connected).`);
    }
    const list = available
      .map((device) => `  - ${device.name} (${device.marketingName || "iOS"}, udid=${device.udid})`)
      .join("\n");
    throw new Error(
      `No connected physical iOS device matched "${query}". Connected devices:\n${list}`,
    );
  }

  if (available.length === 1) {
    return available[0];
  }
  if (available.length === 0) {
    throw new Error(
      "No connected physical iOS device found. Connect an iPhone via USB or Wi-Fi and ensure Developer Mode is enabled.",
    );
  }

  const list = available
    .map((device) => `  - ${device.name} (${device.marketingName || "iOS"}, udid=${device.udid})`)
    .join("\n");
  throw new Error(`Multiple physical iOS devices are connected; pass --id <udid|name>:\n${list}`);
}

function parseRuntimeVersion(runtimeKey) {
  const match = /SimRuntime\.iOS-(\d+)(?:-(\d+))?(?:-(\d+))?/i.exec(runtimeKey);
  if (!match) {
    return [0, 0, 0];
  }
  return [Number(match[1]), Number(match[2] ?? 0), Number(match[3] ?? 0)];
}

function compareSimulators(a, b) {
  const aBooted = a.state === "Booted" ? 1 : 0;
  const bBooted = b.state === "Booted" ? 1 : 0;
  if (aBooted !== bBooted) {
    return bBooted - aBooted;
  }

  const aPhone = a.isPhone ? 1 : 0;
  const bPhone = b.isPhone ? 1 : 0;
  if (aPhone !== bPhone) {
    return bPhone - aPhone;
  }

  if (a.lastUsedAt !== b.lastUsedAt) {
    if (!a.lastUsedAt) {
      return 1;
    }
    if (!b.lastUsedAt) {
      return -1;
    }
    return b.lastUsedAt.localeCompare(a.lastUsedAt);
  }

  for (let i = 0; i < 3; i += 1) {
    if (a.runtimeVersion[i] !== b.runtimeVersion[i]) {
      return b.runtimeVersion[i] - a.runtimeVersion[i];
    }
  }

  const byName = a.name.localeCompare(b.name);
  if (byName !== 0) {
    return byName;
  }
  return a.udid.localeCompare(b.udid);
}

export function selectSimulator(simctlJson, query) {
  const runtimeMap = simctlJson?.devices ?? {};
  const simulators = [];

  for (const [runtimeKey, entries] of Object.entries(runtimeMap)) {
    if (!/SimRuntime\.iOS-/i.test(runtimeKey) || !Array.isArray(entries)) {
      continue;
    }
    const runtimeVersion = parseRuntimeVersion(runtimeKey);
    for (const entry of entries) {
      if (entry.isAvailable === false || !entry.udid || !entry.name) {
        continue;
      }
      const isPhone =
        Boolean(entry.deviceTypeIdentifier?.includes("iPhone")) || entry.name.startsWith("iPhone");
      simulators.push({
        udid: entry.udid,
        name: entry.name,
        state: entry.state ?? "Shutdown",
        isPhone,
        lastUsedAt: entry.lastUsedAt ?? "",
        runtimeVersion,
      });
    }
  }

  if (query) {
    const matched = matchCandidate(simulators, query, ["udid", "name"]);
    if (matched.length === 0) {
      if (simulators.length === 0) {
        throw new Error(
          "No available iOS simulator found. Install an iOS Simulator runtime in Xcode Settings -> Components.",
        );
      }
      const list = [...simulators]
        .sort(compareSimulators)
        .map((sim) => `  - ${sim.name} (${sim.udid}) [${sim.state}]`)
        .join("\n");
      throw new Error(
        `No available iOS simulator matched "${query}". Available simulators:\n${list}`,
      );
    }
    return [...matched].sort(compareSimulators)[0];
  }

  const booted = simulators.filter((sim) => sim.state === "Booted");
  if (booted.length === 1) {
    return booted[0];
  }
  if (booted.length > 1) {
    const list = booted.map((sim) => `  - ${sim.name} (${sim.udid})`).join("\n");
    throw new Error(`Multiple iOS simulators are booted; pass --id <udid|name>:\n${list}`);
  }

  if (simulators.length === 0) {
    throw new Error(
      "No available iOS simulator found. Install an iOS Simulator runtime in Xcode Settings -> Components.",
    );
  }

  return [...simulators].sort(compareSimulators)[0];
}

export function shouldSyncWebAssets(iosRoot, swiftOnly) {
  if (!swiftOnly) {
    return true;
  }
  const indexPath = resolve(iosRoot, "ios/App/App/public/index.html");
  return !existsSync(indexPath);
}

export function computeSpmFingerprint(iosRoot) {
  const resolvedPath = resolve(iosRoot, SPM_MANIFEST_PATHS[0]);
  if (!existsSync(resolvedPath)) {
    return null;
  }

  const hash = createHash("sha256");
  for (const relPath of SPM_MANIFEST_PATHS) {
    const fullPath = resolve(iosRoot, relPath);
    hash.update(relPath);
    hash.update("\0");
    if (existsSync(fullPath)) {
      const content = readFileSync(fullPath);
      hash.update(String(content.byteLength));
      hash.update("\0");
      hash.update(content);
    } else {
      hash.update("missing\0");
    }
  }
  return hash.digest("hex");
}

export function isSpmCacheWarm(spmDir, fingerprint) {
  if (!fingerprint) {
    return false;
  }
  const checkoutsDir = resolve(spmDir, "checkouts");
  const stampFile = resolve(spmDir, SPM_STAMP_FILE);
  if (!existsSync(checkoutsDir) || !existsSync(stampFile)) {
    return false;
  }
  return readFileSync(stampFile, "utf8").trim() === fingerprint;
}

export function buildXcodeArgs({ options, target, derivedDataDir, spmDir, spmWarm }) {
  const destination =
    options.mode === "sim" ? `platform=iOS Simulator,id=${target.udid}` : "generic/platform=iOS";

  const args = [
    "-project",
    "ios/App/App.xcodeproj",
    "-scheme",
    "App",
    "-configuration",
    options.configuration,
    "-destination",
    destination,
    "-derivedDataPath",
    derivedDataDir,
    "-clonedSourcePackagesDirPath",
    spmDir,
  ];

  if (spmWarm) {
    args.push("-skipPackageUpdates", "-onlyUsePackageVersionsFromResolvedFile");
  }

  if (options.mode === "sim") {
    args.push("CODE_SIGN_IDENTITY=-");
  } else {
    args.push("-allowProvisioningUpdates");
    if (options.team) {
      args.push(`DEVELOPMENT_TEAM=${options.team}`);
    }
  }

  if (options.bundleIdExplicit) {
    args.push(`PRODUCT_BUNDLE_IDENTIFIER=${options.bundleId}`);
  }

  args.push("build");
  return args;
}

export function formatDevicectlFailure(output, targetName, statusOrSignal) {
  if (/CoreDeviceError error 4016|Locked|not, or could not be, unlocked/i.test(output)) {
    return `Device "${targetName}" is locked. Unlock its screen and re-run with --swift-only to install the finished build immediately.`;
  }
  return `xcrun devicectl failed (${statusOrSignal})`;
}

function runCommand(command, args, { captureStdout = false, env } = {}) {
  const result = spawnSync(command, args, {
    cwd: iosDir,
    env: env ?? process.env,
    encoding: captureStdout ? "utf8" : undefined,
    stdio: captureStdout ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args[0] ?? ""} failed (${result.status ?? result.signal})`.trim(),
    );
  }
  return result.stdout ?? "";
}

function runDevicectl(args, targetName) {
  const result = spawnSync("xcrun", ["devicectl", ...args], {
    cwd: iosDir,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const combined = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    throw new Error(formatDevicectlFailure(combined, targetName, result.status ?? result.signal));
  }
}

function printHelp() {
  console.log(
    "pnpm --filter @silverhand/ios sim [--id <udid|name>] [--swift-only] [--configuration Debug|Release] [--bundle-id <id>] [--no-launch]",
  );
  console.log(
    "pnpm --filter @silverhand/ios device [--id <udid|name>] [--swift-only] [--configuration Release|Debug] [--team <id>] [--bundle-id <id>] [--no-launch]",
  );
  console.log(
    "Builds incrementally under .cache/, caches SwiftPM checkouts in .cache/ios-spm, installs App.app, and launches it.",
  );
}

function discoverPhysicalDevice(cacheRoot, query) {
  mkdirSync(cacheRoot, { recursive: true });
  const jsonPath = resolve(cacheRoot, `devicectl-devices-${process.pid}.json`);
  try {
    runCommand("xcrun", ["devicectl", "list", "devices", "--json-output", jsonPath], {
      captureStdout: true,
    });
    const parsed = JSON.parse(readFileSync(jsonPath, "utf8"));
    return selectPhysicalDevice(parsed, query);
  } finally {
    rmSync(jsonPath, { force: true });
  }
}

function discoverSimulator(query) {
  const stdout = runCommand("xcrun", ["simctl", "list", "devices", "available", "-j"], {
    captureStdout: true,
  });
  return selectSimulator(JSON.parse(stdout), query);
}

function resolveSimulatorHostApp() {
  const probe = spawnSync("xcode-select", ["-p"], { encoding: "utf8" });
  const developerDir = probe.status === 0 ? probe.stdout.trim() : "";
  if (developerDir) {
    const candidates = [
      resolve(developerDir, "Applications/Simulator.app"),
      resolve(developerDir, "../Applications/Simulator.app"),
      resolve(developerDir, "../Applications/DeviceHub.app"),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return "Simulator";
}

function main() {
  const options = runOptions(process.argv.slice(2), process.env);
  if (options.help) {
    printHelp();
    return;
  }

  const cacheRoot = resolve(iosDir, "../../.cache");
  const spmDir = resolve(cacheRoot, "ios-spm");
  const derivedDataDir = resolve(
    cacheRoot,
    options.mode === "sim" ? "ios-derived" : "ios-derived-device",
  );

  const target =
    options.mode === "sim"
      ? discoverSimulator(options.id)
      : discoverPhysicalDevice(cacheRoot, options.id);

  console.log(
    `Target ${options.mode === "sim" ? "simulator" : "device"}: ${target.name} (${target.udid}) [${options.configuration}]`,
  );

  if (shouldSyncWebAssets(iosDir, options.swiftOnly)) {
    if (options.swiftOnly) {
      console.log("Bundled web assets missing; running pnpm sync before Xcode build.");
    }
    const syncEnv =
      options.configuration === "Release"
        ? { ...process.env, NODE_ENV: "production" }
        : process.env;
    runCommand("pnpm", ["sync"], { env: syncEnv });
  }

  mkdirSync(derivedDataDir, { recursive: true });
  mkdirSync(spmDir, { recursive: true });

  const preBuildFingerprint = computeSpmFingerprint(iosDir);
  const spmWarm = isSpmCacheWarm(spmDir, preBuildFingerprint);
  const xcodeArgs = buildXcodeArgs({
    options,
    target,
    derivedDataDir,
    spmDir,
    spmWarm,
  });
  runCommand("xcodebuild", xcodeArgs);

  const postBuildFingerprint = computeSpmFingerprint(iosDir);
  if (postBuildFingerprint && existsSync(resolve(spmDir, "checkouts"))) {
    writeFileSync(resolve(spmDir, SPM_STAMP_FILE), `${postBuildFingerprint}\n`);
  }

  const sdkSuffix = options.mode === "sim" ? "iphonesimulator" : "iphoneos";
  const appPath = resolve(
    derivedDataDir,
    `Build/Products/${options.configuration}-${sdkSuffix}/App.app`,
  );
  if (!existsSync(appPath)) {
    throw new Error(`Built app bundle not found at ${appPath}.`);
  }

  if (options.mode === "sim") {
    if (target.state !== "Booted") {
      runCommand("xcrun", ["simctl", "bootstatus", target.udid, "-b"]);
    }
    if (!options.noLaunch) {
      runCommand("open", [
        "-a",
        resolveSimulatorHostApp(),
        "--args",
        "-CurrentDeviceUDID",
        target.udid,
      ]);
    }
    runCommand("xcrun", ["simctl", "install", target.udid, appPath]);
    if (!options.noLaunch) {
      runCommand("xcrun", [
        "simctl",
        "launch",
        "--terminate-running-process",
        target.udid,
        options.bundleId,
      ]);
    }
  } else {
    runDevicectl(["device", "install", "app", "--device", target.udid, appPath], target.name);
    if (!options.noLaunch) {
      runDevicectl(
        [
          "device",
          "process",
          "launch",
          "--terminate-existing",
          "--device",
          target.udid,
          options.bundleId,
        ],
        target.name,
      );
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
