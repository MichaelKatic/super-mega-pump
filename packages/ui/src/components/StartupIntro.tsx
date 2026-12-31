import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import logoP from "../assets/logo-p.png";
import logoWordmark from "../assets/logo-wordmark.png";
import { planBolts } from "../lib/lightningBolt.js";

type IntroPhase = "loading" | "shine" | "wash" | "collapse" | "exit" | "done";

// Measured boundaries in logo-wordmark.png (1280x163):
// - "SUPER MEGA" : 0% .. 66.72% (x: 0..854)
// - Lightning P  : 66.72% .. 75.23% (x: 854..963, center 71.48%)
// - "UMP"        : 75.23% .. 100% (x: 963..1280)
const P_CENTER_PCT = 71.48;
const CENTER_SHIFT_PCT = 50 - P_CENTER_PCT; // -21.48%

function preloadImage(src: string): Promise<void> {
  return new Promise((resolve) => {
    const img = new Image();
    img.src = src;
    if (img.complete) {
      if (typeof img.decode === "function") {
        img.decode().then(resolve, resolve);
      } else {
        resolve();
      }
      return;
    }
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(resolve, resolve);
      } else {
        resolve();
      }
    };
    img.onerror = () => resolve();
  });
}

/**
 * Little lightning strikes across every gap where letters come close together, firing left to
 * right as the color washes across. Pure CSS: the jagged shapes are clip-path polygons, the glow
 * is layered drop-shadows and the flicker is keyframes. The gap positions come from
 * `scripts/lightning-gaps.py`, so a different logo only needs that script re-run.
 */
const IntroLightning: React.FC = memo(() => {
  const bolts = useMemo(() => planBolts(), []);
  return (
    <div className="smp-lightning-field" aria-hidden>
      {bolts.map((b) => (
        <div
          key={b.id}
          className="smp-bolt"
          style={
            {
              left: `${b.cx}%`,
              top: `${b.cy}%`,
              width: `${b.widthCqw}cqw`,
              height: `${b.heightCqw}cqw`,
              transform: `translate(-50%, -50%) rotate(${b.angleDeg}deg)`,
              "--d1": `${b.delays[0]}ms`,
              "--d2": `${b.delays[1]}ms`,
            } as React.CSSProperties
          }
        >
          <span className="smp-bolt-bloom" style={{ width: `${b.bloomCqw}cqw` }} />
          <span className="smp-bolt-glow">
            {b.variants.map((v, i) => (
              <span key={i} className={`smp-bolt-layer smp-bolt-v${i}`}>
                <i className="smp-bolt-halo" style={{ clipPath: v.halo }} />
                <i className="smp-bolt-core" style={{ clipPath: v.core }} />
              </span>
            ))}
          </span>
        </div>
      ))}
    </div>
  );
});

// The HTML boot splash fades its logo in over 420ms (apps/desktop/index.html). Taking over
// before that finishes would snap a half-faded logo to full opacity.
const BOOT_LOGO_FADE_MS = 460;

const bootSplash = (): HTMLElement | null => document.getElementById("smp-boot-splash");

// An intro that unmounts removes the boot splash, but only after a beat: React StrictMode
// (and a fast remount after a dev reload) unmounts and immediately remounts the intro, and the
// remounted intro still draws on top of that splash. Removing it synchronously left the logo
// floating over the UI with no background.
let pendingSplashRemoval = 0;

const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export const StartupIntro: React.FC = () => {
  const [phase, setPhase] = useState<IntroPhase>("loading");
  const [started, setStarted] = useState(false);
  const hadBootSplashRef = useRef(
    typeof document !== "undefined" && Boolean(document.getElementById("smp-boot-splash")),
  );
  // Whether the boot splash is still underneath to supply the background. Re-checked when
  // the intro starts drawing, so a splash that is already gone never leaves it transparent.
  const [splashUnder, setSplashUnder] = useState(hadBootSplashRef.current);

  const removeBootSplash = useCallback(() => {
    bootSplash()?.remove();
  }, []);

  // Hand off from the HTML boot splash without a visible seam: the intro draws the logo on
  // the same frame the splash logo is hidden, while the splash's glow blobs keep running
  // underneath (restarting them would make the background jump). The splash then fades out
  // together with the intro.
  const hideBootLogo = useCallback(() => {
    const logo = document.getElementById("smp-boot-logo");
    if (logo) logo.style.visibility = "hidden";
  }, []);

  const skip = useCallback(() => {
    removeBootSplash();
    setPhase("done");
  }, [removeBootSplash]);

  // Wait for both logo images to decode + first paint before starting the timeline,
  // so cold startup never burns through the animation before pixels are visible.
  useEffect(() => {
    window.clearTimeout(pendingSplashRemoval);
    let cancelled = false;
    let raf1 = 0;
    let raf2 = 0;

    const begin = () => {
      if (cancelled) return;
      raf1 = window.requestAnimationFrame(() => {
        raf2 = window.requestAnimationFrame(() => {
          if (!cancelled) {
            setPhase((prev) => (prev === "done" ? "done" : "shine"));
            setStarted(true);
            if (hadBootSplashRef.current && bootSplash()) {
              hideBootLogo();
            } else {
              setSplashUnder(false);
              removeBootSplash();
            }
          }
        });
      });
    };
    let begun = false;
    const beginAfterBootFade = () => {
      if (begun) return;
      begun = true;
      const wait = hadBootSplashRef.current
        ? Math.max(0, BOOT_LOGO_FADE_MS - performance.now())
        : 0;
      if (wait > 0) fadeWait = window.setTimeout(begin, wait);
      else begin();
    };
    let fadeWait = 0;

    const safety = window.setTimeout(beginAfterBootFade, 350);
    Promise.all([preloadImage(logoWordmark), preloadImage(logoP)]).then(() => {
      window.clearTimeout(safety);
      beginAfterBootFade();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
        removeBootSplash();
        setPhase("done");
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      cancelled = true;
      window.clearTimeout(safety);
      window.clearTimeout(fadeWait);
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(pendingSplashRemoval);
      pendingSplashRemoval = window.setTimeout(removeBootSplash, 100);
    };
  }, [removeBootSplash, hideBootLogo]);

  // Drive the boot splash's glow (left running underneath) through the same collapse and
  // fade-out as the intro, then remove it.
  useEffect(() => {
    if (!hadBootSplashRef.current) return;
    const splash = bootSplash();
    if (!splash) return;
    const field = splash.querySelector<HTMLElement>(".smp-nodule-field");
    if (field) {
      field.style.transition = "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)";
      field.style.transform =
        phase === "collapse" || phase === "exit" ? "scale(0.86)" : "scale(1)";
    }
    if (phase === "exit") {
      splash.style.transition = "opacity 360ms ease-out";
      splash.style.opacity = "0";
    }
    if (phase === "done") splash.remove();
  }, [phase]);

  // Run the 4-beat sequence once the wordmark is painted ("shine" -> "wash" -> "collapse" -> "exit" -> "done")
  useEffect(() => {
    if (!started) return;

    const advance = (next: IntroPhase) =>
      setPhase((prev) => (prev === "done" ? "done" : next));

    const tWash = window.setTimeout(() => advance("wash"), 650);
    const tCollapse = window.setTimeout(() => advance("collapse"), 1350);
    const tExit = window.setTimeout(() => advance("exit"), 1900);
    const tDone = window.setTimeout(() => advance("done"), 2280);

    return () => {
      window.clearTimeout(tWash);
      window.clearTimeout(tCollapse);
      window.clearTimeout(tExit);
      window.clearTimeout(tDone);
    };
  }, [started]);

  if (phase === "done") return null;

  const isVisible = phase !== "loading";
  const isWashing = phase === "wash";
  const isCollapsed = phase === "collapse" || phase === "exit";
  const isExiting = phase === "exit";

  return (
    <div
      role="presentation"
      onClick={skip}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 9999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        // With the boot splash underneath, it supplies the background and the glow.
        backgroundColor: splashUnder ? "transparent" : "#090b10",
        cursor: "pointer",
        userSelect: "none",
        opacity: isExiting || (!isVisible && splashUnder) ? 0 : 1,
        pointerEvents: isExiting ? "none" : "auto",
        transition: isExiting ? "opacity 360ms ease-out" : "none",
      }}
    >
      {/* Organic, multi-node nodular glow that constantly drifts and morphs
          (only without the boot splash, whose own glow keeps running underneath) */}
      {!splashUnder && (
      <div
        className="smp-nodule-field"
        style={{
          position: "absolute",
          inset: 0,
          pointerEvents: "none",
          overflow: "hidden",
          transform: isCollapsed ? "scale(0.86)" : "scale(1)",
          transition: "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        <div className="smp-nodule smp-nodule-a" />
        <div className="smp-nodule smp-nodule-b" />
        <div className="smp-nodule smp-nodule-c" />
        <div className="smp-nodule smp-nodule-d" />
      </div>
      )}

      {/* Centered wordmark stage that glides so the lightning P lands at 50% center on collapse */}
      {isVisible && (
        <div
          className={splashUnder ? undefined : "smp-intro-stage-in"}
          style={{
            position: "relative",
            width: "min(82vw, 820px)",
            padding: "0 24px",
            boxSizing: "border-box",
          }}
        >
          <div
            style={{
              position: "relative",
              width: "100%",
              aspectRatio: "1280 / 163",
              // Lets the lightning size itself in `cqw` units relative to the logo.
              containerType: "inline-size",
              transform: isCollapsed
                ? `translateX(${CENTER_SHIFT_PCT}%)`
                : "translateX(0%)",
              transition: "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)",
            }}
          >
            {/* ── LEFT SEGMENT: "SUPER MEGA" ─────────────────────────────── */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                transformOrigin: `${P_CENTER_PCT}% 50%`,
                transform: isCollapsed
                  ? "scaleX(0.05) scaleY(0.82) translateX(6%)"
                  : "scaleX(1) scaleY(1) translateX(0%)",
                opacity: isCollapsed ? 0 : 1,
                transition:
                  "transform 420ms cubic-bezier(0.4, 0, 0.2, 1), opacity 320ms ease-out",
              }}
            >
              {/* Grayscale base (revealed as the color washes away left -> right) */}
              <img
                src={logoWordmark}
                alt=""
                loading="eager"
                decoding="sync"
                draggable={false}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  clipPath: "inset(0 33.28% 0 0%)",
                  filter: "grayscale(1) brightness(0.65) contrast(1.06)",
                }}
              />
              {/* Colored overlay wiped from left edge toward the lightning P with a soft gradient edge */}
              <img
                src={logoWordmark}
                alt=""
                loading="eager"
                decoding="sync"
                draggable={false}
                className={isWashing ? "smp-wash-left-active" : undefined}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  clipPath: "inset(0 33.28% 0 0%)",
                  opacity: isCollapsed ? 0 : 1,
                }}
              />
            </div>

            {/* ── RIGHT SEGMENT: "UMP" ───────────────────────────────────── */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                transformOrigin: `${P_CENTER_PCT}% 50%`,
                transform: isCollapsed
                  ? "scaleX(0.05) scaleY(0.82) translateX(-6%)"
                  : "scaleX(1) scaleY(1) translateX(0%)",
                opacity: isCollapsed ? 0 : 1,
                transition:
                  "transform 420ms cubic-bezier(0.4, 0, 0.2, 1), opacity 320ms ease-out",
              }}
            >
              {/* Grayscale base (revealed as the color washes away right -> left) */}
              <img
                src={logoWordmark}
                alt=""
                loading="eager"
                decoding="sync"
                draggable={false}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  clipPath: "inset(0 0% 0 75.23%)",
                  filter: "grayscale(1) brightness(0.65) contrast(1.06)",
                }}
              />
              {/* Colored overlay wiped from right edge toward the lightning P with a soft gradient edge */}
              <img
                src={logoWordmark}
                alt=""
                loading="eager"
                decoding="sync"
                draggable={false}
                className={isWashing ? "smp-wash-right-active" : undefined}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  clipPath: "inset(0 0% 0 75.23%)",
                  opacity: isCollapsed ? 0 : 1,
                }}
              />
            </div>

            {/* ── SOFT CIRCULAR AMBIENT GLOW BEHIND LIGHTNING "P" (zero rectangular edges) ── */}
            <div
              style={{
                position: "absolute",
                left: `${P_CENTER_PCT}%`,
                top: "50%",
                width: "22%",
                aspectRatio: "1 / 1",
                transform: "translate(-50%, -50%)",
                borderRadius: "9999px",
                pointerEvents: "none",
                background:
                  "radial-gradient(circle, rgba(34,211,238,0.34) 0%, rgba(168,85,247,0.26) 42%, rgba(251,113,133,0.12) 64%, rgba(9,11,16,0) 76%)",
                filter: "blur(16px)",
                opacity: isWashing || isCollapsed ? 1 : 0,
                transition: "opacity 420ms ease-out",
              }}
            />

            {/* ── CENTER HERO: LIGHTNING "P" (stays vivid color throughout) ── */}
            <div
              style={{
                position: "absolute",
                inset: 0,
                pointerEvents: "none",
                transformOrigin: `${P_CENTER_PCT}% 50%`,
                transform: isCollapsed ? "scale(1.65)" : "scale(1)",
                opacity: isCollapsed ? 0 : 1,
                transition:
                  "transform 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 240ms ease-out 100ms",
              }}
            >
              <img
                src={logoWordmark}
                alt="Super Mega Pump"
                loading="eager"
                decoding="sync"
                draggable={false}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "contain",
                  clipPath: "inset(0 24.77% 0 66.72%)",
                }}
              />
            </div>

            {/* ── HIGH-RES LONE "P" (cross-fades in as the wordmark collapses) ── */}
            <img
              src={logoP}
              alt="Super Mega Pump"
              loading="eager"
              decoding="sync"
              draggable={false}
              style={{
                position: "absolute",
                pointerEvents: "none",
                left: `${P_CENTER_PCT}%`,
                top: "50%",
                height: "104%",
                width: "auto",
                transform: isExiting
                  ? "translate(-50%, -50%) scale(1.95)"
                  : isCollapsed
                    ? "translate(-50%, -50%) scale(1.78)"
                    : "translate(-50%, -50%) scale(0.95)",
                opacity: isCollapsed ? 1 : 0,
                filter:
                  "drop-shadow(0 0 22px rgba(34,211,238,0.65)) drop-shadow(0 0 42px rgba(168,85,247,0.5)) drop-shadow(0 0 64px rgba(251,113,133,0.35))",
                transition:
                  "transform 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 260ms ease-out",
              }}
            />

            {/* Faded (not unmounted) on collapse so a strike mid-glow never pops off. */}
            {!prefersReducedMotion() && (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  zIndex: 4,
                  pointerEvents: "none",
                  opacity: isCollapsed ? 0 : 1,
                  transition: "opacity 260ms ease-out",
                }}
              >
                <IntroLightning />
              </div>
            )}

            {/* ── FLOWING SHINE OVERLAY (masked strictly to all letters) ── */}
            {phase === "shine" && (
              <div
                className="smp-shine-layer"
                style={{
                  position: "absolute",
                  inset: 0,
                  pointerEvents: "none",
                  WebkitMaskImage: `url(${logoWordmark})`,
                  maskImage: `url(${logoWordmark})`,
                  WebkitMaskSize: "contain",
                  maskSize: "contain",
                  WebkitMaskRepeat: "no-repeat",
                  maskRepeat: "no-repeat",
                  WebkitMaskPosition: "center",
                  maskPosition: "center",
                  mixBlendMode: "screen",
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
};
