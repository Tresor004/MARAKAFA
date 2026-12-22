import { useState } from "react";
import { usePwaInstall } from "../pwa";
import { Modal, Button, useToast } from "./ui";
import { IconInstall, IconCheck } from "./Icons";
import { LOCAL_MODE } from "../api";

/** Bouton « Installer l'application » du menu + marche à suivre quand le navigateur ne peut pas l'afficher lui-même. */
export default function InstallAppButton({ onDone }: { onDone?: () => void }) {
  const pwa = usePwaInstall();
  const { push } = useToast();
  const [help, setHelp] = useState(false);

  if (pwa.installed) {
    return (
      <div className="flex items-center gap-3 px-3 py-2 rounded-xl text-xs font-medium text-emerald-700 bg-emerald-50">
        <IconCheck size={16} /> Application installée
      </div>
    );
  }

  const click = async () => {
    if (pwa.canPrompt) {
      const r = await pwa.prompt();
      if (r === "accepted") { push("Installation en cours…"); onDone?.(); }
      return;
    }
    setHelp(true);
  };

  return (
    <>
      <button onClick={click}
        className="group w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-sm font-semibold text-slate-800 bg-gradient-to-r from-sky-50 to-indigo-50 border border-sky-200 hover:border-sky-400 hover:from-sky-100 hover:to-indigo-100 transition">
        <span className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center flex-shrink-0 group-hover:scale-105 transition"><IconInstall size={16} /></span>
        <span className="text-left leading-tight min-w-0">
          Installer l'application
          <span className="block text-[11px] font-normal text-slate-500 truncate">{pwa.platform === "desktop" ? "Sur cet ordinateur" : "Sur l'écran d'accueil"}</span>
        </span>
      </button>

      <Modal open={help} onClose={() => setHelp(false)} title="Installer l'application" size="sm"
        footer={<div className="flex justify-end"><Button onClick={() => setHelp(false)}>J'ai compris</Button></div>}>
        <div className="space-y-4 text-sm text-slate-700">
          {!pwa.secure && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs">
              L'installation n'est possible que sur une adresse sécurisée (<b>https://…</b>) ou sur <b>localhost</b>.
              Sur un téléphone relié au réseau local (http://192.168…), utilisez la version en ligne ou ajoutez simplement un raccourci à l'écran d'accueil.
            </div>
          )}
          {pwa.platform === "ios" && (
            <ol className="list-decimal pl-5 space-y-2">
              {!pwa.isSafari && <li>Ouvrez cette page dans <b>Safari</b> (l'installation sur iPhone/iPad passe par Safari).</li>}
              <li>Touchez le bouton <b>Partager</b> <span aria-hidden>⬆️</span> en bas (ou en haut sur iPad).</li>
              <li>Choisissez <b>« Sur l'écran d'accueil »</b>.</li>
              <li>Touchez <b>Ajouter</b> : l'icône Hi-Market apparaît sur votre écran d'accueil.</li>
            </ol>
          )}
          {pwa.platform === "android" && (
            <ol className="list-decimal pl-5 space-y-2">
              <li>Ouvrez le menu du navigateur <b>⋮</b> (en haut à droite dans Chrome).</li>
              <li>Touchez <b>« Installer l'application »</b> ou <b>« Ajouter à l'écran d'accueil »</b>.</li>
              <li>Confirmez : l'application s'ouvre ensuite en plein écran depuis son icône.</li>
            </ol>
          )}
          {pwa.platform === "desktop" && (
            <ol className="list-decimal pl-5 space-y-2">
              <li>Dans <b>Chrome</b> ou <b>Edge</b>, cliquez sur l'icône d'installation <span aria-hidden>⊕</span> à droite de la barre d'adresse.</li>
              <li>Ou ouvrez le menu <b>⋮</b> / <b>…</b> puis <b>« Installer Hi-Market »</b> (Edge : <b>Applications → Installer ce site en tant qu'application</b>).</li>
              <li>L'application s'ouvre alors dans sa propre fenêtre et apparaît dans le menu Démarrer.</li>
            </ol>
          )}
          <p className="text-xs text-slate-500">{LOCAL_MODE
            ? "Version sans serveur : les données restent enregistrées dans ce navigateur, l'application installée les retrouve."
            : "Les données restent celles du serveur de la boutique : l'application installée affiche les mêmes ventes, stocks et clients."}</p>
        </div>
      </Modal>
    </>
  );
}
