import crypto from "node:crypto";
import * as pty from "node-pty";

export interface PtySession {
  id: string;
  process: pty.IPty;
}

export class PtyManager {
  private readonly ptys = new Map<string, PtySession>();

  create(options: {
    cwd: string;
    cols?: number;
    rows?: number;
    env?: NodeJS.ProcessEnv;
    command?: string[];
    onData: (ptyId: string, chunk: string) => void;
    onExit: (ptyId: string, exitCode: number) => void;
  }): string {
    const id = crypto.randomUUID();
    const isWin = process.platform === "win32";

    const shell =
      options.command && options.command.length > 0
        ? options.command[0]!
        : isWin
          ? "powershell.exe"
          : process.env.SHELL || "/bin/bash";

    const args =
      options.command && options.command.length > 1
        ? options.command.slice(1)
        : isWin
          ? ["-NoLogo"]
          : [];

    const proc = pty.spawn(shell, args, {
      name: "xterm-256color",
      cols: options.cols ?? 100,
      rows: options.rows ?? 28,
      cwd: options.cwd,
      env: (options.env ?? process.env) as Record<string, string>,
      // On Windows, the default conpty kill() path forks a helper node process
      // without windowsHide, which flashes a console window (the daemon has no
      // console). The bundled conpty.dll path avoids that helper entirely.
      ...(isWin ? { useConptyDll: true } : {}),
    });

    this.ptys.set(id, { id, process: proc });

    proc.onData((chunk) => options.onData(id, chunk));
    proc.onExit(({ exitCode }) => {
      this.ptys.delete(id);
      options.onExit(id, exitCode);
    });

    return id;
  }

  write(ptyId: string, data: string): void {
    this.ptys.get(ptyId)?.process.write(data);
  }

  resize(ptyId: string, cols: number, rows: number): void {
    this.ptys.get(ptyId)?.process.resize(Math.max(10, cols), Math.max(4, rows));
  }

  kill(ptyId: string): void {
    const entry = this.ptys.get(ptyId);
    if (!entry) return;
    entry.process.kill();
    this.ptys.delete(ptyId);
  }

  killAll(): void {
    for (const id of this.ptys.keys()) {
      this.kill(id);
    }
  }
}
