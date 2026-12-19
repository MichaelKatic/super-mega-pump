import { startPumpDaemon } from "./server.js";

async function main(): Promise<void> {
  const portArg = process.env.PUMP_DAEMON_PORT
    ? Number.parseInt(process.env.PUMP_DAEMON_PORT, 10)
    : 47831;

  const handle = await startPumpDaemon({
    port: Number.isFinite(portArg) ? portArg : 47831,
  });

  console.log(
    `[pump-daemon] listening on ws://127.0.0.1:${handle.port} (pid=${process.pid})`,
  );

  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

void main();
