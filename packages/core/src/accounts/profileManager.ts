import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AccountProfile, ProviderId } from "@pump/shared";
import type { PumpStore } from "../db/repositories.js";

export class AccountProfileManager {
  constructor(
    private readonly store: PumpStore,
    private readonly profilesRootDir: string,
  ) {}

  list(provider?: ProviderId): AccountProfile[] {
    return this.store.listAccounts(provider);
  }

  create(input: {
    provider: ProviderId;
    label: string;
    isDefault?: boolean;
  }): AccountProfile {
    const id = crypto.randomUUID();
    const configDir = path.join(this.profilesRootDir, input.provider, id);
    fs.mkdirSync(configDir, { recursive: true });
    return this.store.createAccount({
      id,
      provider: input.provider,
      label: input.label,
      configDir,
      isDefault: input.isDefault,
    });
  }

  setDefault(accountId: string): AccountProfile {
    return this.store.setDefaultAccount(accountId);
  }

  remove(accountId: string): void {
    const account = this.store.getAccount(accountId);
    this.store.deleteAccount(accountId);
    if (account && account.configDir.startsWith(this.profilesRootDir)) {
      fs.rmSync(account.configDir, { recursive: true, force: true });
    }
  }

  resolveEnv(
    provider: ProviderId,
    account: AccountProfile | null,
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = { ...process.env };
    if (!account) {
      return env;
    }
    fs.mkdirSync(account.configDir, { recursive: true });
    switch (provider) {
      case "claude":
        env.CLAUDE_CONFIG_DIR = account.configDir;
        break;
      case "codex":
        env.CODEX_HOME = account.configDir;
        break;
      case "agy":
        env.ANTIGRAVITY_CLI_CONFIG_DIR = account.configDir;
        break;
      case "ollama":
        break;
    }
    return env;
  }
}
