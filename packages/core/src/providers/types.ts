import type {
  AccountProfile,
  NormalizedEventType,
  ProviderAuthStatus,
  ProviderCapabilities,
  ProviderCliStatus,
  ProviderId,
} from "@pump/shared";

export interface ProviderTurnCallbacks {
  onEvent: (type: NormalizedEventType, payload: Record<string, unknown>) => void;
  onExternalSessionId: (externalSessionId: string) => void;
  onExit: (code: number | null, interrupted: boolean) => void;
}

export interface ProviderToolPolicyFlags {
  disallowedTools: string[];
  mcpConfigPath?: string;
  strictMcpConfig?: boolean;
  systemPromptNotice?: string;
}

export interface ProviderTurnOptions {
  cwd: string;
  prompt: string;
  externalSessionId: string | null;
  account: AccountProfile | null;
  env: NodeJS.ProcessEnv;
  model?: string;
  permissionMode?: "acceptEdits" | "auto" | "manual" | "plan" | "bypassPermissions";
  toolPolicy?: ProviderToolPolicyFlags;
  /** Additional readable directories outside cwd (e.g. attached images/assets). */
  extraDirs?: string[];
  /** JSON Schema string for structured-output turns (plain model answer mode). */
  jsonSchema?: string;
  /** Path to a system prompt file for structured/isolated turns. */
  systemPromptFile?: string;
  /** Disable built-in CLI tools (pure model answer mode). */
  disableTools?: boolean;
  /** Do not persist CLI session history on disk. */
  noSessionPersistence?: boolean;
  callbacks: ProviderTurnCallbacks;
}

export interface ProviderTurnHandle {
  respondControlRequest(
    requestId: string,
    payload: { approved: boolean; responseText?: string; updatedInput?: Record<string, unknown> },
  ): void;
  pause(): Promise<void>;
  abort(): void;
}

export interface ProviderAdapter {
  readonly provider: ProviderId;
  readonly displayName: string;
  readonly supportedInMilestone1: boolean;
  readonly supported?: boolean;
  readonly capabilities?: ProviderCapabilities;
  detectCli(): Promise<ProviderCliStatus>;
  checkAuth?(
    account: AccountProfile | null,
    env?: NodeJS.ProcessEnv,
  ): Promise<ProviderAuthStatus>;
  startTurn(options: ProviderTurnOptions): ProviderTurnHandle;
  getLoginCommand(account: AccountProfile | null): string[];
}
