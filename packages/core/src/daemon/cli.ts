import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { getPumpPaths } from "../db/paths.js";
import { startPumpDaemon, type DaemonStateFile } from "./server.js";

interface DaemonHealthResponse {
  ok: boolean;
  pid?: number;
}

function probeHealth(port: number): Promise<DaemonHealthResponse | null> {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/health`, (res) => {
      let body = "";
      res.on("data", (c) => {
        body += String(c);
      });
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        try {
          resolve(JSON.parse(body) as DaemonHealthResponse);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("error", () => resolve(null));
    req.setTimeout(1000, () => {
      req.destroy();
      resolve(null);
    });
  });
}

async function checkExistingDaemon(defaultPort: number): Promise<boolean> {
  const paths = getPumpPaths();
  try {
    if (fs.existsSync(paths.daemonStatePath)) {
      const state = JSON.parse(
        fs.readFileSync(paths.daemonStatePath, "utf8"),
      ) as Partial<DaemonStateFile>;
      if (state.port && state.pid && state.pid !== process.pid) {
        const health = await probeHealth(state.port);
        if (health?.ok && health.pid === state.pid) {
          console.log(
            `[${new Date().toISOString()}] [pump-daemon] already healthy on ws://127.0.0.1:${state.port} (pid=${state.pid}); skipping duplicate startup`,
          );
          return true;
        }
      }
    }
  } catch {
    // Ignore corrupt daemon.json and continue
  }

  // If using the default home dir and default port, ensure we don't spawn alongside
  // an existing live daemon listening on that port.
  const defaultHome = path.join(os.homedir(), ".super-mega-pump");
  const isDefaultHome =
    path.resolve(paths.homeDir).toLowerCase() ===
    path.resolve(defaultHome).toLowerCase();
  if (isDefaultHome && defaultPort > 0) {
    const health = await probeHealth(defaultPort);
    if (health?.ok && health.pid && health.pid !== process.pid) {
      console.log(
        `[${new Date().toISOString()}] [pump-daemon] another daemon is already healthy on default port ${defaultPort} (pid=${health.pid}); skipping duplicate startup`,
      );
      return true;
    }
  }

  return false;
}

process.on("unhandledRejection", (reason) => {
  console.error(
    `[${new Date().toISOString()}] [pump-daemon] unhandledRejection:`,
    reason,
  );
});

process.on("uncaughtException", (err) => {
  console.error(
    `[${new Date().toISOString()}] [pump-daemon] uncaughtException:`,
    err,
  );
});

async function main(): Promise<void> {
  const portArg = process.env.PUMP_DAEMON_PORT
    ? Number.parseInt(process.env.PUMP_DAEMON_PORT, 10)
    : 47831;
  const resolvedPort = Number.isFinite(portArg) ? portArg : 47831;

  if (await checkExistingDaemon(resolvedPort)) {
    process.exit(0);
  }

  const handle = await startPumpDaemon({
    port: resolvedPort,
  });

  console.log(
    `[${new Date().toISOString()}] [pump-daemon] listening on ws://127.0.0.1:${handle.port} (pid=${process.pid})`,
  );

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
