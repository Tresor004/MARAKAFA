import { useEffect, useState } from "react";
import { api } from "../api";
import { useStore, fmtCurrency } from "../store";
import { CashSession } from "../types";
import { Modal, Button, Field, inputClass, useToast } from "./ui";
import { parseNum } from "../utils/packs";

/**
 * Ouverture de caisse : montant de la journée de la veille, montant présent dans le tiroir et mot de passe du caissier.
 * Sans caisse ouverte, aucune vente n'est possible ; l'administrateur est alerté de chaque ouverture.
 */
export function OpenCashModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { openCashSession, currentUser } = useStore();
  const { push } = useToast();
  const [previous, setPrevious] = useState("");
  const [floatAmount, setFloatAmount] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<CashSession | null>(null);

  // Repère : dernière caisse fermée par ce caissier (le serveur ne renvoie que les siennes, ou toutes pour un admin).
  useEffect(() => {
    if (!open || !currentUser) return;
    let alive = true;
    api<CashSession[]>("GET", "/cash-sessions")
      .then(rows => { if (alive) setLast(rows.find(r => r.status === "closed" && r.userId === currentUser.id) ?? null); })
      .catch(() => { /* simple repère : on s'en passe */ });
    return () => { alive = false; };
  }, [open, currentUser]);

  const reset = () => { setPrevious(""); setFloatAmount(""); setPassword(""); };
  const close = () => { reset(); onClose(); };

  const num = (v: string) => parseNum(v) ?? NaN;
  const prevNum = num(previous), floatNum = num(floatAmount);

  const submit = async () => {
    if (busy) return;
    if (!Number.isFinite(prevNum) || prevNum < 0) return push("Saisissez le montant de la journée de la veille (0 s'il n'y en a pas)", "error");
    if (!Number.isFinite(floatNum) || floatNum < 0) return push("Saisissez le montant présent dans la caisse (0 si elle est vide)", "error");
    if (!password) return push("Saisissez votre mot de passe", "error");
    setBusy(true);
    const ok = await openCashSession({ previousDayAmount: prevNum, openingFloat: floatNum, password });
    setBusy(false);
    if (ok) { push("Caisse ouverte — l'administrateur a été prévenu"); close(); }
    else setPassword("");
  };
  const onEnter = (e: React.KeyboardEvent) => { if (e.key === "Enter") void submit(); };

  return (
    <Modal open={open} onClose={close} title="Ouvrir la caisse" size="sm"
      footer={<div className="flex gap-2 justify-end"><Button variant="ghost" onClick={close}>Annuler</Button><Button onClick={submit} disabled={busy}>Ouvrir la caisse</Button></div>}>
      <div className="space-y-4">
        <p className="text-xs text-slate-600">Aucune vente n'est possible tant que la caisse est fermée. L'administrateur sera prévenu de l'ouverture.</p>
        <Field label="Montant de la journée de la veille" hint="Recette de la journée précédente (0 s'il n'y en a pas).">
          <input autoFocus type="text" inputMode="decimal" autoComplete="off" className={inputClass} placeholder="0" value={previous}
            onChange={e => setPrevious(e.target.value)} onKeyDown={onEnter} />
        </Field>
        {last && (
          <div className="text-xs text-slate-600 bg-slate-50 rounded-xl p-3">
            Dernière fermeture{last.closedAt ? ` le ${new Date(last.closedAt).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` : ""} :
            ventes <b>{fmtCurrency(last.summary.salesTotal)}</b>{last.countedCash != null && <> · espèces comptées <b>{fmtCurrency(last.countedCash)}</b></>}
          </div>
        )}
        <Field label="Montant présent à l'ouverture" hint="Comptez les espèces du tiroir avant la première vente (0 s'il est vide).">
          <input type="text" inputMode="decimal" autoComplete="off" className={inputClass} placeholder="0" value={floatAmount}
            onChange={e => setFloatAmount(e.target.value)} onKeyDown={onEnter} />
        </Field>
        <Field label="Votre mot de passe" hint="Confirme que c'est bien vous qui ouvrez la caisse.">
          <input type="password" autoComplete="current-password" className={inputClass} value={password}
            onChange={e => setPassword(e.target.value)} onKeyDown={onEnter} />
        </Field>
      </div>
    </Modal>
  );
}

/** Fermeture de caisse : comptage physique comparé aux espèces attendues. */
export function CloseCashModal({ session, onClose }: { session: CashSession | null; onClose: () => void }) {
  const { closeCashSession } = useStore();
  const { push } = useToast();
  const [counted, setCounted] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  if (!session) return null;

  const s = session.summary;
  const countedNum = parseNum(counted) ?? NaN;
  const diff = Number.isFinite(countedNum) ? countedNum - s.expectedCash : null;

  const submit = async () => {
    if (busy || diff === null) return;
    setBusy(true);
    const closed = await closeCashSession(session.id, countedNum, note);
    setBusy(false);
    if (!closed) return;
    const d = closed.difference ?? 0;
    push(Math.abs(d) < 0.005 ? "Caisse fermée — aucun écart" : `Caisse fermée — écart de ${d > 0 ? "+" : ""}${fmtCurrency(d)}`, Math.abs(d) < 0.005 ? "success" : "info");
    setCounted(""); setNote("");
    onClose();
  };

  return (
    <Modal open onClose={onClose} title="Fermer la caisse" size="md"
      footer={<div className="flex gap-2 justify-end"><Button variant="ghost" onClick={onClose}>Annuler</Button><Button variant="danger" onClick={submit} disabled={busy || diff === null}>Fermer la caisse</Button></div>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2 text-sm">
          <Stat label="Ventes" value={`${s.salesCount} · ${fmtCurrency(s.salesTotal)}`} />
          <Stat label="Montant à l'ouverture" value={fmtCurrency(session.openingFloat)} />
          <Stat label="Encaissé en espèces" value={fmtCurrency(s.cashIn)} />
          <Stat label="Remboursements" value={fmtCurrency(s.refunds)} />
          {s.settlements > 0 && <Stat label="Créances encaissées" value={fmtCurrency(s.settlements)} />}
          {s.creditGranted > 0 && <Stat label="Vendu à crédit" value={fmtCurrency(s.creditGranted)} />}
        </div>
        {Object.keys(s.byMethod).length > 0 && (
          <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
            {Object.entries(s.byMethod).map(([m, v]) => <span key={m}>{m} : <b>{fmtCurrency(v)}</b></span>)}
          </div>
        )}
        <div className="p-3 rounded-xl bg-slate-900 text-white flex justify-between items-center">
          <span className="font-semibold">Espèces attendues dans le tiroir</span>
          <span className="text-xl font-black">{fmtCurrency(s.expectedCash)}</span>
        </div>
        <Field label="Espèces comptées">
          <input autoFocus type="text" inputMode="decimal" autoComplete="off" className={inputClass} placeholder="Montant compté" value={counted} onChange={e => setCounted(e.target.value)} />
        </Field>
        {diff !== null && (
          <div className={`p-3 rounded-xl text-sm font-semibold ${Math.abs(diff) < 0.005 ? "bg-emerald-50 text-emerald-700" : diff < 0 ? "bg-rose-50 text-rose-700" : "bg-amber-50 text-amber-700"}`}>
            {Math.abs(diff) < 0.005 ? "Aucun écart : la caisse est juste." : diff < 0 ? `Il manque ${fmtCurrency(-diff)} dans le tiroir.` : `Il y a ${fmtCurrency(diff)} en trop dans le tiroir.`}
          </div>
        )}
        <Field label="Commentaire (facultatif)">
          <input className={inputClass} placeholder="Explication d'un éventuel écart" value={note} onChange={e => setNote(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="p-3 bg-slate-50 rounded-xl"><div className="text-[10px] uppercase text-slate-500 font-semibold">{label}</div><div className="font-bold mt-0.5">{value}</div></div>;
}
