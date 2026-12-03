import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildXcodeArgs,
  computeSpmFingerprint,
  formatDevicectlFailure,
  isSpmCacheWarm,
  runOptions,
  selectPhysicalDevice,
  selectSimulator,
  shouldSyncWebAssets,
} from "../scripts/run.mjs";

describe("runOptions", () => {
  it("parses simulator defaults and ignores ambient DEVELOPMENT_TEAM", () => {
    expect(runOptions(["sim"], { DEVELOPMENT_TEAM: "G6R45TZYFC" })).toEqual({
      help: false,
      mode: "sim",
      id: undefined,
      configuration: "Debug",
      swiftOnly: false,
      noLaunch: false,
      team: undefined,
      bundleId: "com.silverhand.ios",
      bundleIdExplicit: false,
    });
  });

  it("parses physical device overrides from flags and environment", () => {
    expect(
      runOptions(["device", "--swift-only", "--no-launch", "--id", "粘九日"], {
        DEVELOPMENT_TEAM: "ABC1234567",
        PRODUCT_BUNDLE_IDENTIFIER: "dev.example.silverhand",
      }),
    ).toEqual({
      help: false,
      mode: "device",
      id: "粘九日",
      configuration: "Release",
      swiftOnly: true,
      noLaunch: true,
      team: "ABC1234567",
      bundleId: "dev.example.silverhand",
      bundleIdExplicit: true,
    });
  });

  it("validates mode, configuration, team, and bundle identifier", () => {
    expect(runOptions(["--help"])).toEqual({ help: true });
    expect(() => runOptions([])).toThrow('Specify target mode: "sim" or "device"');
    expect(() => runOptions(["sim", "extra"])).toThrow('Specify target mode: "sim" or "device"');
    expect(() => runOptions(["sim", "--configuration", "Beta"])).toThrow("--configuration");
    expect(() => runOptions(["sim", "--team", "G6R45TZYFC"])).toThrow("--team only applies");
    expect(() => runOptions(["device", "--team", "bad-team"])).toThrow(
      "10-character Apple Team ID",
    );
    expect(() => runOptions(["device", "--bundle-id", "../evil"])).toThrow(
      "Invalid bundle identifier",
    );
    expect(() => runOptions(["sim", "--id", "   "])).toThrow("--id must not be empty");
  });
});

describe("selectPhysicalDevice", () => {
  const sampleDevicectl = {
    result: {
      devices: [
        {
          identifier: "SIM-UUID",
          properties: {
            connection: { pairingState: "paired", state: "disconnected" },
            hardware: {
              platform: "iOS",
              reality: "simulated",
              udid: "SIM-UDID",
              marketingName: "iPhone 18 Pro",
            },
            state: { name: "iPhone 18 Pro" },
          },
        },
        {
          identifier: "OFFLINE-CORE-ID",
          properties: {
            connection: { pairingState: "paired", state: "unavailable" },
            hardware: {
              platform: "iOS",
              reality: "physical",
              udid: "00008101-OFFLINE",
              marketingName: "iPhone 12 Pro",
            },
            state: { name: "Old iPhone" },
          },
        },
        {
          identifier: "CONNECTED-CORE-ID",
          properties: {
            connection: { pairingState: "paired", state: "connected", transportType: "wired" },
            hardware: {
              platform: "iOS",
              reality: "physical",
              udid: "00008150-ONLINE",
              marketingName: "iPhone 17 Pro Max",
            },
            state: { name: "粘九日" },
          },
        },
      ],
    },
  };

  it("auto-selects the single connected physical iPhone and skips simulators/offline devices", () => {
    expect(selectPhysicalDevice(sampleDevicectl)).toMatchObject({
      udid: "00008150-ONLINE",
      name: "粘九日",
    });
  });

  it("matches by name, marketingName, identifier, or UDID and explains offline matches", () => {
    expect(selectPhysicalDevice(sampleDevicectl, "iphone 17 pro max").udid).toBe("00008150-ONLINE");
    expect(selectPhysicalDevice(sampleDevicectl, "CONNECTED-CORE-ID").udid).toBe("00008150-ONLINE");
    expect(() => selectPhysicalDevice(sampleDevicectl, "iPhone 12 Pro")).toThrow(
      "paired but currently unavailable",
    );
  });

  it("requires --id when multiple physical devices are connected", () => {
    const twoConnected = {
      result: {
        devices: [
          ...sampleDevicectl.result.devices,
          {
            identifier: "WIFI-CORE-ID",
            connectionProperties: {
              pairingState: "paired",
              tunnelState: "disconnected",
              transportType: "localNetwork",
            },
            deviceProperties: { name: "Second Phone" },
            hardwareProperties: {
              platform: "iOS",
              reality: "physical",
              udid: "00008140-WIFI",
              marketingName: "iPhone 16",
            },
          },
        ],
      },
    };
    expect(() => selectPhysicalDevice(twoConnected)).toThrow("Multiple physical iOS devices");
    expect(selectPhysicalDevice(twoConnected, "Second Phone").udid).toBe("00008140-WIFI");
  });
});

describe("selectSimulator", () => {
  const sampleSimctl = {
    devices: {
      "com.apple.CoreSimulator.SimRuntime.watchOS-13-0": [
        { udid: "WATCH-1", name: "Apple Watch", state: "Booted", isAvailable: true },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-26-4": [
        {
          udid: "SIM-OLD",
          name: "iPhone 16 Pro",
          deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-16-Pro",
          state: "Shutdown",
          isAvailable: true,
          lastUsedAt: "2026-11-01T00:00:00Z",
        },
      ],
      "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [
        {
          udid: "SIM-IPAD",
          name: "iPad Pro",
          deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPad-Pro",
          state: "Shutdown",
          isAvailable: true,
          lastUsedAt: "2026-12-03T08:00:00Z",
        },
        {
          udid: "SIM-RECENT-IPHONE",
          name: "iPhone Duo",
          deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-Duo",
          state: "Shutdown",
          isAvailable: true,
          lastUsedAt: "2026-12-03T06:00:00Z",
        },
      ],
    },
  };

  it("prefers iPhone over iPad and most recently used when none are booted", () => {
    expect(selectSimulator(sampleSimctl).udid).toBe("SIM-RECENT-IPHONE");
  });

  it("picks the single booted iOS simulator and requires --id when multiple are booted", () => {
    const oneBooted = structuredClone(sampleSimctl);
    oneBooted.devices["com.apple.CoreSimulator.SimRuntime.iOS-26-4"][0].state = "Booted";
    expect(selectSimulator(oneBooted).udid).toBe("SIM-OLD");

    oneBooted.devices["com.apple.CoreSimulator.SimRuntime.iOS-27-2"][1].state = "Booted";
    expect(() => selectSimulator(oneBooted)).toThrow("Multiple iOS simulators are booted");
    expect(selectSimulator(oneBooted, "iPhone Duo").udid).toBe("SIM-RECENT-IPHONE");
  });
});

describe("SPM cache and xcodebuild args", () => {
  it("tracks SPM manifest changes and guards --swift-only when web assets are missing", () => {
    const root = mkdtempSync(resolve(tmpdir(), "ios-run-test-"));
    try {
      const spmDir = resolve(root, "spm");
      const resolvedFile = resolve(
        root,
        "ios/App/App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved",
      );
      const capPackage = resolve(root, "ios/App/CapApp-SPM/Package.swift");
      const nativePackage = resolve(root, "native/Package.swift");
      mkdirSync(resolve(resolvedFile, ".."), { recursive: true });
      mkdirSync(resolve(capPackage, ".."), { recursive: true });
      mkdirSync(resolve(nativePackage, ".."), { recursive: true });

      expect(shouldSyncWebAssets(root, true)).toBe(true);
      mkdirSync(resolve(root, "ios/App/App/public"), { recursive: true });
      writeFileSync(resolve(root, "ios/App/App/public/index.html"), "<!doctype html>");
      expect(shouldSyncWebAssets(root, true)).toBe(false);
      expect(shouldSyncWebAssets(root, false)).toBe(true);

      expect(computeSpmFingerprint(root)).toBeNull();
      writeFileSync(resolvedFile, '{"version":3}');
      writeFileSync(capPackage, "// cap 8.5.2");
      writeFileSync(nativePackage, "// native");

      const fp1 = computeSpmFingerprint(root);
      expect(fp1).toMatch(/^[a-f0-9]{64}$/);
      expect(isSpmCacheWarm(spmDir, fp1)).toBe(false);

      mkdirSync(resolve(spmDir, "checkouts"), { recursive: true });
      writeFileSync(resolve(spmDir, ".resolved-sha256"), `${fp1}\n`);
      expect(isSpmCacheWarm(spmDir, fp1)).toBe(true);

      writeFileSync(capPackage, "// cap 8.6.0");
      const fp2 = computeSpmFingerprint(root);
      expect(fp2).not.toBe(fp1);
      expect(isSpmCacheWarm(spmDir, fp2)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("constructs clean xcodebuild arguments for simulator and device targets", () => {
    const simArgs = buildXcodeArgs({
      options: runOptions(["sim"]),
      target: { udid: "SIM-1" },
      derivedDataDir: "/repo/.cache/ios-derived",
      spmDir: "/repo/.cache/ios-spm",
      spmWarm: true,
    });
    expect(simArgs).toContain("platform=iOS Simulator,id=SIM-1");
    expect(simArgs).toContain("CODE_SIGN_IDENTITY=-");
    expect(simArgs).toContain("-skipPackageUpdates");
    expect(simArgs).not.toContain("-allowProvisioningUpdates");

    const deviceArgs = buildXcodeArgs({
      options: runOptions(["device", "--team", "ABC1234567", "--bundle-id", "dev.test.app"]),
      target: { udid: "DEV-1" },
      derivedDataDir: "/repo/.cache/ios-derived-device",
      spmDir: "/repo/.cache/ios-spm",
      spmWarm: false,
    });
    expect(deviceArgs).toContain("generic/platform=iOS");
    expect(deviceArgs).toContain("-allowProvisioningUpdates");
    expect(deviceArgs).toContain("DEVELOPMENT_TEAM=ABC1234567");
    expect(deviceArgs).toContain("PRODUCT_BUNDLE_IDENTIFIER=dev.test.app");
    expect(deviceArgs).not.toContain("-skipPackageUpdates");
  });

  it("explains locked physical device errors clearly", () => {
    expect(
      formatDevicectlFailure("com.apple.dt.CoreDeviceError error 4016 (0xFB0)", "粘九日", 1),
    ).toContain('Device "粘九日" is locked');
    expect(formatDevicectlFailure("other error", "粘九日", 1)).toBe("xcrun devicectl failed (1)");
  });
});
