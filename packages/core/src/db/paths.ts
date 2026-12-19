import os from "node:os";
import path from "node:path";
import fs from "node:fs";

export interface PumpPaths {
  homeDir: string;
  dbPath: string;
  profilesDir: string;
  daemonStatePath: string;
  daemonLogPath: string;
}

export function getPumpPaths(overrideHomeDir?: string): PumpPaths {
  const homeDir =
    overrideHomeDir ??
    process.env.PUMP_HOME_DIR ??
    path.join(os.homedir(), ".super-mega-pump");

  const profilesDir = path.join(homeDir, "profiles");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(profilesDir, { recursive: true });

  return {
    homeDir,
    dbPath: path.join(homeDir, "pump.db"),
    profilesDir,
    daemonStatePath: path.join(homeDir, "daemon.json"),
    daemonLogPath: path.join(homeDir, "daemon.log"),
  };
}
