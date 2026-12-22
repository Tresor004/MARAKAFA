import { useEffect, useState } from "react";

/**
 * Installation de l'application (PWA) sur ordinateur, téléphone ou tablette.
 * L'événement `beforeinstallprompt` (Chrome, Edge, Android, Samsung Internet…) peut arriver avant l'affichage
 * du menu : il est capté dès le chargement du module (importé en tête de main.tsx).
 * Safari (iPhone/iPad) et Firefox ne le proposent pas : on affiche alors la marche à suivre.
 */

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installedNow = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault(); // on garde l'invitation pour notre bouton « Installer l'application »
    deferred = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => { deferred = null; installedNow = true; notify(); });
}

export type InstallPlatform = "ios" | "android" | "desktop";

function detectPlatform(): InstallPlatform {
  const ua = navigator.userAgent;
  // iPadOS se présente comme un Mac : on le reconnaît à l'écran tactile
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

/** L'application tourne-t-elle déjà comme application installée ? */
export function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches
    || window.matchMedia?.("(display-mode: window-controls-overlay)").matches
    || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

export function usePwaInstall() {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force(n => n + 1);
    listeners.add(l);
    const mq = window.matchMedia?.("(display-mode: standalone)");
    mq?.addEventListener?.("change", l);
    return () => { listeners.delete(l); mq?.removeEventListener?.("change", l); };
  }, []);

  const platform = detectPlatform();
  return {
    /** Le navigateur peut afficher sa fenêtre d'installation */
    canPrompt: !!deferred,
    installed: installedNow || isStandalone(),
    platform,
    /** L'installation exige une adresse sécurisée (https ou localhost) */
    secure: window.isSecureContext,
    isSafari: /^((?!chrome|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent),
    async prompt(): Promise<"accepted" | "dismissed" | "unavailable"> {
      if (!deferred) return "unavailable";
      const ev = deferred;
      deferred = null; // une invitation ne peut servir qu'une fois
      await ev.prompt();
      const { outcome } = await ev.userChoice;
      notify();
      return outcome;
    },
  };
}
