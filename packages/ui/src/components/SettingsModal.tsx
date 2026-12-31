import React, { memo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  AlertCircle,
  AppWindow,
  BookA,
  Check,
  Code2,
  Download,
  ExternalLink,
  Globe,
  Info,
  Link2,
  MessageSquare,
  Moon,
  Palette,
  Settings,
  Sun,
  X,
} from "lucide-react";
import {
  SMP_COMPONENTS,
  SMP_COPYRIGHT,
  SMP_GITHUB_URL,
  SMP_VERSION,
} from "@pump/shared";
import {
  openLinkWithMode,
  useLinkPrefsStore,
  type LinkOpenMode,
} from "../store/useLinkPrefsStore.js";
import {
  COLOR_THEMES,
  useThemeStore,
  type ColorMode,
  type SettingsCategoryId,
} from "../store/useThemeStore.js";
import { ImportSettingsPanel } from "./ImportSettingsPanel.js";
import { DictionarySettingsPanel } from "./DictionarySettingsPanel.js";
import { HighlightedCode } from "./HighlightedCode.js";
import { SAMPLE_CODE, SYNTAX_LANGUAGES } from "../lib/syntaxHighlight.js";
import {
  FOLLOW_APP_SYNTAX,
  SYNTAX_THEMES,
  resolveSyntaxTheme,
} from "../lib/syntaxThemes.js";
import { useChatPrefsStore } from "../store/useChatPrefsStore.js";
import { autoCorrectAvailable } from "../lib/autoCorrect.js";
import { useModalLayer } from "../hooks/useModalLayer.js";
import { NewChatSortSetting } from "./NewChatProjectPicker.js";

/** Reusable branded "Super Mega Pump" wordmark with logo coloring:
 *  Super = yellow, Mega = orange, Pump = SMP prism gradient
 */
export const SmpBrandText: React.FC<{ className?: string }> = memo(
  ({ className = "" }) => (
    <span className={`inline-flex items-baseline gap-1 font-bold tracking-tight ${className}`}>
      <span style={{ color: "#facc15" }}>Super</span>
      <span style={{ color: "#fb923c" }}>Mega</span>
      <span
        className="bg-clip-text text-transparent"
        style={{
          backgroundImage: "linear-gradient(to right, #22d3ee, #a78bfa, #f472b6)",
        }}
      >
        Pump
      </span>
    </span>
  ),
);

/** Miniature live UI preview rendered inside theme & dark/light tiles */
const MiniUiPreview: React.FC<{
  bg: string;
  panel: string;
  surface: string;
  border: string;
  accent: string;
  accentSecondary: string;
  text: string;
  muted: string;
}> = ({ bg, panel, surface, border, accent, accentSecondary, text, muted }) => (
  <div
    className="overflow-hidden rounded-lg border shadow-inner"
    style={{ backgroundColor: bg, borderColor: border }}
  >
    {/* Mini top bar */}
    <div
      className="flex items-center justify-between border-b px-2 py-1"
      style={{ backgroundColor: panel, borderColor: border }}
    >
      <div className="flex items-center gap-1">
        <span
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: accent }}
        />
        <span
          className="h-1.5 w-6 rounded-full opacity-80"
          style={{ backgroundColor: text }}
        />
      </div>
      <div className="flex items-center gap-1">
        <span
          className="h-1.5 w-3 rounded-full opacity-50"
          style={{ backgroundColor: muted }}
        />
        <span
          className="h-1.5 w-1.5 rounded-full"
          style={{ backgroundColor: accentSecondary }}
        />
      </div>
    </div>
    {/* Mini body: sidebar + chat area */}
    <div className="flex h-14">
      <div
        className="flex w-10 flex-col gap-1 border-r p-1.5"
        style={{ backgroundColor: panel, borderColor: border }}
      >
        <span
          className="h-1.5 w-full rounded"
          style={{ backgroundColor: accent, opacity: 0.85 }}
        />
        <span
          className="h-1.5 w-4/5 rounded"
          style={{ backgroundColor: muted, opacity: 0.45 }}
        />
        <span
          className="h-1.5 w-3/4 rounded"
          style={{ backgroundColor: muted, opacity: 0.35 }}
        />
      </div>
      <div className="flex flex-1 flex-col justify-between p-1.5">
        <div className="space-y-1">
          <div
            className="ml-auto h-2 w-10 rounded"
            style={{ backgroundColor: accent, opacity: 0.35 }}
          />
          <div
            className="h-2.5 w-14 rounded"
            style={{ backgroundColor: surface, border: `1px solid ${border}` }}
          />
        </div>
        <div
          className="flex items-center justify-between rounded px-1.5 py-0.5"
          style={{ backgroundColor: surface, border: `1px solid ${border}` }}
        >
          <span
            className="h-1 w-8 rounded-full"
            style={{ backgroundColor: muted, opacity: 0.5 }}
          />
          <span
            className="h-2 w-2 rounded-full"
            style={{ backgroundColor: accent }}
          />
        </div>
      </div>
    </div>
  </div>
);

const CATEGORIES: Array<{
  id: SettingsCategoryId;
  label: string;
  icon: React.ReactNode;
}> = [
  { id: "display", label: "Display", icon: <Palette className="h-4 w-4" /> },
  { id: "chat", label: "Chat", icon: <MessageSquare className="h-4 w-4" /> },
  { id: "dictionary", label: "Dictionary", icon: <BookA className="h-4 w-4" /> },
  { id: "code", label: "Code", icon: <Code2 className="h-4 w-4" /> },
  {
    id: "issues",
    label: "Issue Reporter",
    icon: <AlertCircle className="h-4 w-4" />,
  },
  { id: "links", label: "Links", icon: <Link2 className="h-4 w-4" /> },
  { id: "import", label: "Import", icon: <Download className="h-4 w-4" /> },
  { id: "info", label: "Info", icon: <Info className="h-4 w-4" /> },
];

const LINK_OPTIONS: Array<{
  mode: LinkOpenMode;
  label: string;
  description: string;
  icon: React.ReactNode;
}> = [
  {
    mode: "external",
    label: "Default Browser",
    description: "Open links in your system's default web browser",
    icon: <ExternalLink className="h-4 w-4 text-emerald-400" />,
  },
  {
    mode: "tab",
    label: "SMP Tab",
    description: "Open links as an embedded web tab in the main area",
    icon: <Globe className="h-4 w-4 text-cyan-400" />,
  },
  {
    mode: "popup",
    label: "SMP Window",
    description: "Open links in a separate branded Super Mega Pump window",
    icon: <AppWindow className="h-4 w-4 text-violet-400" />,
  },
];

export const SettingsModal: React.FC = memo(() => {
  const {
    open,
    category,
    mode,
    themeId,
    syntaxThemeId,
    showSelectionReporter,
    setMode,
    setThemeId,
    setSyntaxThemeId,
    setShowSelectionReporter,
    setCategory,
    close,
    openIssueModal,
  } = useThemeStore(
    useShallow((s) => ({
      open: s.settingsModalOpen,
      category: s.settingsCategory,
      mode: s.mode,
      themeId: s.themeId,
      syntaxThemeId: s.syntaxThemeId,
      showSelectionReporter: s.showSelectionReporter,
      setMode: s.setMode,
      setThemeId: s.setThemeId,
      setSyntaxThemeId: s.setSyntaxThemeId,
      setShowSelectionReporter: s.setShowSelectionReporter,
      setCategory: s.setSettingsCategory,
      close: s.closeSettingsModal,
      openIssueModal: s.openIssueModal,
    })),
  );

  const autoCorrectSpelling = useChatPrefsStore((s) => s.autoCorrectSpelling);
  const setAutoCorrectSpelling = useChatPrefsStore((s) => s.setAutoCorrectSpelling);
  const defaultLinkMode = useLinkPrefsStore((s) => s.defaultLinkAction);
  const setDefaultLinkMode = useLinkPrefsStore((s) => s.setDefaultLinkAction);

  const backdrop = useModalLayer(open, close);
  const [previewLang, setPreviewLang] = useState<string>("typescript");

  if (!open) return null;

  const activeTheme =
    COLOR_THEMES.find((t) => t.id === themeId) ?? COLOR_THEMES[0]!;

  return (
    <div
      data-report-ignore=""
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      {...backdrop}
    >
      <div
        className="flex h-[560px] max-h-[88vh] w-full max-w-3xl overflow-hidden rounded-2xl border bg-[#0d1117] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Left categorized vertical nav */}
        <aside className="flex w-48 shrink-0 flex-col border-r bg-[#090b10] p-3">
          <div className="mb-3 flex items-center gap-2 px-2 py-1">
            <Settings className="h-4 w-4 text-cyan-400" />
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-300">
              Settings
            </span>
          </div>
          <nav className="space-y-1">
            {CATEGORIES.map((cat) => {
              const active = category === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategory(cat.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition ${
                    active
                      ? "bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30"
                      : "text-slate-400 hover:bg-slate-800/70 hover:text-slate-100"
                  }`}
                >
                  {cat.icon}
                  <span>{cat.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="mt-auto border-t pt-3 px-2 text-[10px] text-slate-500">
            <div className="font-mono text-slate-400">v{SMP_VERSION}</div>
            <div className="mt-0.5 truncate">Super Mega Pump</div>
          </div>
        </aside>

        {/* Right content area */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex items-center justify-between border-b px-5 py-3.5">
            <div>
              <h2 className="text-sm font-semibold text-white">
                {CATEGORIES.find((c) => c.id === category)?.label ?? "Settings"}
              </h2>
              <p className="text-[11px] text-slate-400">
                {category === "display" &&
                  "Customize appearance mode and color theme across Super Mega Pump"}
                {category === "dictionary" &&
                  "Words the spell checker treats as correctly spelled"}
                {category === "code" &&
                  "Syntax highlighting theme for code in chat, files and diffs"}
                {category === "issues" &&
                  "Configure highlight-to-report and GitHub Issues integration"}
                {category === "links" &&
                  "Choose how clicked links open by default"}
                {category === "import" &&
                  "Choose which local AI tools' chats are imported"}
                {category === "info" &&
                  "Version, copyright, and component reference"}
              </p>
            </div>
            <button
              type="button"
              onClick={close}
              title="Close settings"
              className="rounded-md p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {category === "display" && (
              <div className="space-y-6">
                {/* Appearance Mode (Dark / Light) with UI preview tiles */}
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Appearance Mode
                  </h3>
                  <div className="grid grid-cols-2 gap-3">
                    {(["dark", "light"] as ColorMode[]).map((m) => {
                      const selected = mode === m;
                      const palette =
                        m === "light" ? activeTheme.light : activeTheme.dark;
                      return (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setMode(m)}
                          className={`group rounded-xl border p-3 text-left transition ${
                            selected
                              ? "border-cyan-500 bg-cyan-500/10 ring-1 ring-cyan-500/40"
                              : "border-slate-800 bg-[#090b10] hover:border-slate-700"
                          }`}
                        >
                          <MiniUiPreview {...palette} />
                          <div className="mt-2.5 flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                              {m === "dark" ? (
                                <Moon className="h-3.5 w-3.5 text-indigo-400" />
                              ) : (
                                <Sun className="h-3.5 w-3.5 text-amber-400" />
                              )}
                              {m === "dark" ? "Dark Mode" : "Light Mode"}
                            </span>
                            {selected && (
                              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-cyan-500 text-slate-950">
                                <Check className="h-2.5 w-2.5" />
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Color Themes with UI preview tiles */}
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Color Themes
                  </h3>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {COLOR_THEMES.map((theme) => {
                      const selected = themeId === theme.id;
                      const palette =
                        mode === "light" ? theme.light : theme.dark;
                      return (
                        <button
                          key={theme.id}
                          type="button"
                          onClick={() => setThemeId(theme.id)}
                          className={`group rounded-xl border p-2.5 text-left transition ${
                            selected
                              ? "border-cyan-500 bg-cyan-500/10 ring-1 ring-cyan-500/40"
                              : "border-slate-800 bg-[#090b10] hover:border-slate-700"
                          }`}
                        >
                          <MiniUiPreview {...palette} />
                          <div className="mt-2 flex items-center justify-between gap-1">
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {theme.name}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{ backgroundColor: palette.accent }}
                              />
                              <span
                                className="h-2.5 w-2.5 rounded-full"
                                style={{
                                  backgroundColor: palette.accentSecondary,
                                }}
                              />
                            </div>
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[10px] text-slate-400">
                            {theme.tagline}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {category === "code" && (
              <div className="space-y-6">
                {/* Code syntax highlighting theme + live sample */}
                <div>
                  <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Code Syntax Highlighting
                  </h3>
                  <div className="mb-3 flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <span>Syntax theme</span>
                      <select
                        value={syntaxThemeId}
                        onChange={(e) => setSyntaxThemeId(e.target.value)}
                        className="rounded-md border border-slate-700 bg-[#090b10] px-2 py-1 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value={FOLLOW_APP_SYNTAX}>
                          Follow app theme ({resolveSyntaxTheme(FOLLOW_APP_SYNTAX, themeId).name})
                        </option>
                        {SYNTAX_THEMES.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-300">
                      <span>Sample language</span>
                      <select
                        value={previewLang}
                        onChange={(e) => setPreviewLang(e.target.value)}
                        className="rounded-md border border-slate-700 bg-[#090b10] px-2 py-1 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none"
                      >
                        {SYNTAX_LANGUAGES.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {SYNTAX_THEMES.map((t) => {
                      const pal = mode === "light" ? t.light : t.dark;
                      const selected =
                        resolveSyntaxTheme(syntaxThemeId, themeId).id === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setSyntaxThemeId(t.id)}
                          className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-[11px] transition ${
                            selected
                              ? "border-cyan-500 bg-cyan-500/10"
                              : "border-slate-800 bg-[#090b10] hover:border-slate-700"
                          }`}
                        >
                          <span className="truncate font-medium text-slate-100">
                            {t.name}
                          </span>
                          <span className="flex shrink-0 gap-0.5">
                            {[pal.kw, pal.str, pal.fn, pal.typ, pal.num].map(
                              (c, i) => (
                                <span
                                  key={i}
                                  className="h-2.5 w-2.5 rounded-full"
                                  style={{ backgroundColor: c }}
                                />
                              ),
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <pre className="max-h-72 overflow-auto rounded-xl border border-slate-800 bg-[#090b10] p-3 font-mono text-xs leading-relaxed">
                    <HighlightedCode
                      code={SAMPLE_CODE[previewLang] ?? ""}
                      lang={previewLang}
                    />
                  </pre>
                </div>
              </div>
            )}

            {category === "chat" && (
              <div className="space-y-4">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-[#090b10] p-4 transition hover:border-slate-700">
                  <input
                    type="checkbox"
                    checked={autoCorrectSpelling}
                    onChange={(e) => setAutoCorrectSpelling(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-cyan-500"
                  />
                  <div>
                    <div className="text-xs font-semibold text-slate-100">
                      Auto-correct spelling errors
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      When you finish a word in the chat box, a misspelled word
                      is replaced with the top dictionary suggestion. Press
                      Ctrl+Z right after to undo a correction. Words in code,
                      paths, ALL CAPS or camelCase are left alone. You can also
                      toggle this by right-clicking a misspelled word.
                    </p>
                    {!autoCorrectAvailable() && (
                      <p className="mt-1 text-[11px] text-amber-300">
                        Spell checking is only available in the desktop app.
                      </p>
                    )}
                  </div>
                </label>

                <div className="rounded-xl border border-slate-800 bg-[#090b10] p-4">
                  <div className="text-xs font-semibold text-slate-100">
                    New chat project list
                  </div>
                  <p className="mb-3 mt-0.5 text-[11px] text-slate-400">
                    How projects are sorted in the dropdown that opens when you
                    click New chat.
                  </p>
                  <NewChatSortSetting />
                </div>
              </div>
            )}

            {category === "issues" && (
              <div className="space-y-4">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-800 bg-[#090b10] p-4 transition hover:border-slate-700">
                  <input
                    type="checkbox"
                    checked={showSelectionReporter}
                    onChange={(e) => setShowSelectionReporter(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-rose-500"
                  />
                  <div>
                    <div className="text-xs font-semibold text-slate-100">
                      Show the red ! when I select text
                    </div>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Highlighting any text in Super Mega Pump pops up a quick
                      red exclamation button so you can report an issue with the
                      selected context attached. The header ! button always
                      remains available.
                    </p>
                  </div>
                </label>

                <div className="rounded-xl border border-slate-800 bg-[#090b10] p-4">
                  <div className="text-xs font-semibold text-slate-100">
                    GitHub Issues Backend
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-400">
                    All reported issues are summarized with your local AI model
                    and published to{" "}
                    <button
                      type="button"
                      onClick={() =>
                        openLinkWithMode(`${SMP_GITHUB_URL}/issues`, "external")
                      }
                      className="text-cyan-400 underline hover:text-cyan-300"
                    >
                      {SMP_GITHUB_URL}/issues
                    </button>{" "}
                    so every user can view, track, and resolve issues together.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      openIssueModal({ tab: "list" });
                    }}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-rose-600/20 px-3 py-1.5 text-xs font-medium text-rose-300 ring-1 ring-rose-500/40 transition hover:bg-rose-600/30"
                  >
                    <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white">
                      !
                    </span>
                    Open Issue Tracker
                  </button>
                </div>
              </div>
            )}

            {category === "links" && (
              <div className="space-y-2.5">
                {LINK_OPTIONS.map((opt) => {
                  const selected = defaultLinkMode === opt.mode;
                  return (
                    <button
                      key={opt.mode}
                      type="button"
                      onClick={() => setDefaultLinkMode(opt.mode)}
                      className={`flex w-full items-start gap-3 rounded-xl border p-3.5 text-left transition ${
                        selected
                          ? "border-cyan-500/70 bg-cyan-500/10"
                          : "border-slate-800 bg-[#090b10] hover:border-slate-700"
                      }`}
                    >
                      <div className="mt-0.5 shrink-0">{opt.icon}</div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-semibold text-slate-100">
                            {opt.label}
                          </span>
                          {selected && (
                            <Check className="h-3.5 w-3.5 text-cyan-400" />
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-400">
                          {opt.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {category === "dictionary" && <DictionarySettingsPanel />}

            {category === "import" && <ImportSettingsPanel />}

            {category === "info" && (
              <div className="space-y-4">
                <div className="rounded-xl border border-slate-800 bg-[#090b10] p-5">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <SmpBrandText className="text-lg" />
                      <p className="mt-1 text-xs text-slate-400">
                        Local-first multi-agent AI coding workspace &amp; command
                        center.
                      </p>
                    </div>
                    <span className="rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 font-mono text-xs font-semibold text-cyan-300">
                      v{SMP_VERSION}
                    </span>
                  </div>

                  <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-4 text-xs">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Version
                      </div>
                      <div className="mt-0.5 font-mono text-slate-200">
                        {SMP_VERSION}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Repository
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          openLinkWithMode(SMP_GITHUB_URL, "external")
                        }
                        className="mt-0.5 text-cyan-400 hover:underline"
                      >
                        MichaelKatic/super-mega-pump
                      </button>
                    </div>
                    <div className="col-span-2">
                      <div className="text-[10px] uppercase tracking-wider text-slate-500">
                        Copyright
                      </div>
                      <div className="mt-0.5 text-slate-300">
                        {SMP_COPYRIGHT}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-[#090b10] p-4">
                  <div className="mb-2 text-xs font-semibold text-slate-200">
                    SMP Components Reference
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {SMP_COMPONENTS.map((comp) => (
                      <div
                        key={comp.id}
                        className="rounded-lg border border-slate-800/80 bg-[#0d1117] px-2.5 py-2"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[11px] font-medium text-slate-200">
                            {comp.label}
                          </span>
                          <span className="font-mono text-[9px] text-slate-500">
                            {comp.id}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {comp.description}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
