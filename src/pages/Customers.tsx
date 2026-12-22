import { useState } from "react";
import { useStore, fmtCurrency, fmtDate } from "../store";
import { Customer } from "../types";
import SettleModal from "../components/SettleModal";
import { Card, Button, Modal, Field, inputClass, Badge, EmptyState } from "../components/ui";
import { IconPlus, IconEdit, IconTrash, IconSearch, IconClose, IconMessage, IconPhone } from "../components/Icons";
import { useToast, useConfirm } from "../components/ui";
import { REMINDER_CHOICES, reminderLabel, todayIso, parseNum } from "../utils/packs";

/** Fiche client modifiable (le solde, les échéances et le cumul sont calculés par le serveur). */
interface CustomerForm { name: string; phone: string; email: string; address: string; creditLimit: string; reminder: string }

const toForm = (c?: Customer): CustomerForm => ({
  name: c?.name ?? "", phone: c?.phone ?? "", email: c?.email ?? "", address: c?.address ?? "",
  creditLimit: c?.creditLimit != null ? String(c.creditLimit) : "",
  reminder: c?.reminderEveryDays != null ? String(c.reminderEveryDays) : "",
});

const customerData = (f: CustomerForm) => ({
  name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim(), address: f.address.trim(),
  creditLimit: parseNum(f.creditLimit),
  reminderEveryDays: f.reminder === "" ? null : Number(f.reminder),
});

/** Indicatifs téléphoniques pour composer un lien WhatsApp à partir d'un numéro local. */
const DIAL: Record<string, string> = {
  "sénégal": "221", "senegal": "221", "côte d'ivoire": "225", "cote d'ivoire": "225", "mali": "223", "burkina faso": "226",
  "bénin": "229", "benin": "229", "togo": "228", "niger": "227", "guinée": "224", "guinee": "224", "cameroun": "237",
  "gabon": "241", "congo": "242", "rdc": "243", "mauritanie": "222", "gambie": "220", "france": "33", "maroc": "212",
};

function waNumber(phone: string, country: string): string {
  const raw = phone.trim();
  let digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+")) return digits;
  if (digits.startsWith("00")) return digits.slice(2);
  digits = digits.replace(/^0+/, "");
  const code = DIAL[country.trim().toLowerCase()] ?? "221";
  return digits.length <= 10 ? code + digits : digits;
}

type DebtFilter = "all" | "debtors" | "overdue";

export default function Customers() {
  const { customers, requestOrExec, shopSettings, canAccess, recordDunning } = useStore();
  const [filter, setFilter] = useState<DebtFilter>("all");
  const [settleFor, setSettleFor] = useState<Customer | null>(null);
  const [dunFor, setDunFor] = useState<Customer | null>(null);
  const [dunText, setDunText] = useState("");
  const { push } = useToast();
  const confirm = useConfirm();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  const [form, setForm] = useState<CustomerForm>(toForm());
  const [search, setSearch] = useState("");
  const today = todayIso();

  const q = search.toLowerCase().trim();
  const owes = (c: Customer) => (c.balance ?? 0) > 0.004;
  const late = (c: Customer) => (c.overdueAmount ?? 0) > 0.004;
  const totalDue = customers.reduce((a, c) => a + (c.balance ?? 0), 0);
  const totalLate = customers.reduce((a, c) => a + (c.overdueAmount ?? 0), 0);
  const debtors = customers.filter(owes).length;
  const lateCount = customers.filter(late).length;
  const filtered = customers
    .filter(c => (filter === "all" || (filter === "debtors" ? owes(c) : late(c))) && (
      !q || c.name.toLowerCase().includes(q) || (c.phone || "").toLowerCase().includes(q) || (c.address || "").toLowerCase().includes(q)))
    // Les retards d'abord, puis les plus gros soldes
    .sort((a, b) => filter === "all" ? 0 : (b.overdueAmount ?? 0) - (a.overdueAmount ?? 0) || (b.balance ?? 0) - (a.balance ?? 0));

  const openAdd = () => { setEditing(null); setForm(toForm()); setOpen(true); };
  const openEdit = (c: Customer) => { setEditing(c); setForm(toForm(c)); setOpen(true); };
  const save = async () => {
    if (!form.name.trim()) return push("Le nom est requis", "error");
    if (form.creditLimit.trim() !== "" && (parseNum(form.creditLimit) == null || (parseNum(form.creditLimit) as number) < 0)) return push("Plafond de crédit invalide", "error");
    const data = customerData(form);
    if (editing) {
      const ok = await requestOrExec({ kind: "customer.update", module: "Clients", action: "Modifier un client", description: `Modification de « ${data.name} »`, details: { nom: data.name }, payload: { id: editing.id, data } });
      if (ok === "error") return;
      push(ok === "done" ? "Client modifié" : "Action en attente de validation");
    } else {
      const ok = await requestOrExec({ kind: "customer.add", module: "Clients", action: "Ajouter un client", description: `Nouveau client « ${data.name} »`, details: { nom: data.name, téléphone: data.phone }, payload: data });
      if (ok === "error") return;
      push(ok === "done" ? "Client ajouté" : "Action en attente de validation");
    }
    setOpen(false);
  };
  const remove = async (c: Customer) => {
    const ok = await confirm({
      title: "Supprimer le client",
      message: `Voulez-vous vraiment supprimer « ${c.name} » de votre liste de clients ?`,
      confirmLabel: "Supprimer",
      variant: "danger",
    });
    if (!ok) return;
    const ok2 = await requestOrExec({ kind: "customer.delete", module: "Clients", action: "Supprimer un client", description: `Suppression de « ${c.name} »`, details: { nom: c.name }, payload: { id: c.id } });
    if (ok2 === "error") return;
    push(ok2 === "done" ? "Client supprimé" : "Action en attente de validation");
  };

  // ───────── Relance du client ─────────
  const openDunning = (c: Customer) => {
    const shop = shopSettings.name || "notre boutique";
    const lateTxt = late(c) && c.nextDueDate ? `, dont ${fmtCurrency(c.overdueAmount ?? 0)} dont l'échéance (${fmtDate(c.nextDueDate)}) est dépassée` : c.nextDueDate ? ` à régler avant le ${fmtDate(c.nextDueDate)}` : "";
    setDunText(`Bonjour ${c.name}, sauf erreur de notre part, vous restez nous devoir ${fmtCurrency(c.balance ?? 0)}${lateTxt}. Merci de passer régler votre solde dès que possible. ${shop}${shopSettings.phone ? ` – ${shopSettings.phone}` : ""}`);
    setDunFor(c);
  };
  const sendDunning = async (channel: "whatsapp" | "sms" | "call" | "other") => {
    if (!dunFor) return;
    const phone = dunFor.phone || "";
    if (channel !== "other" && !phone.trim()) return push("Ce client n'a pas de numéro de téléphone : ajoutez-le dans sa fiche.", "error");
    const text = encodeURIComponent(dunText);
    if (channel === "whatsapp") window.open(`https://wa.me/${waNumber(phone, shopSettings.country || "")}?text=${text}`, "_blank", "noopener");
    if (channel === "sms") window.location.href = `sms:${phone.replace(/[^\d+]/g, "")}?body=${text}`;
    if (channel === "call") window.location.href = `tel:${phone.replace(/[^\d+]/g, "")}`;
    if (channel === "other") {
      try { await navigator.clipboard.writeText(dunText); push("Message copié"); } catch { push("Copie impossible : sélectionnez le texte et copiez-le", "error"); }
    }
    if (await recordDunning(dunFor.id, channel)) push(`Relance de ${dunFor.name} enregistrée`);
    setDunFor(null);
  };

  /** Solde + échéance d'un client */
  const debtCell = (c: Customer) => owes(c) ? (
    <div className="space-y-0.5">
      <Badge tone={late(c) ? "rose" : "amber"}>{fmtCurrency(c.balance ?? 0)}</Badge>
      {late(c) ? <div className="text-[11px] text-rose-600 font-semibold">{fmtCurrency(c.overdueAmount ?? 0)} en retard</div>
        : c.nextDueDate && <div className="text-[11px] text-slate-500">avant le {fmtDate(c.nextDueDate)}</div>}
      {c.lastDunnedAt && <div className="text-[10px] text-slate-400">relancé le {fmtDate(c.lastDunnedAt.slice(0, 10))}</div>}
    </div>
  ) : <span className="text-slate-400">—</span>;

  const actions = (c: Customer, mobile = false) => {
    const btn = mobile ? "flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg text-xs font-semibold transition active:scale-[.97]" : "px-2.5 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1";
    return (
      <>
        {owes(c) && <button onClick={() => openDunning(c)} className={`${btn} bg-amber-50 hover:bg-amber-100 text-amber-800`} title="Relancer le client"><IconMessage size={14} /> Relancer</button>}
        {owes(c) && canAccess("sales") && <button onClick={() => setSettleFor(c)} className={`${btn} bg-emerald-50 hover:bg-emerald-100 text-emerald-700`}>Encaisser</button>}
      </>
    );
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900">Gestion des clients</h1>
          <p className="text-slate-500 text-xs sm:text-sm mt-1">{customers.length} client{customers.length > 1 ? "s" : ""} · Cumul des achats : <b>{fmtCurrency(customers.reduce((a, b) => a + b.totalPurchases, 0))}</b></p>
        </div>
        <Button onClick={openAdd} className="w-full sm:w-auto"><IconPlus size={16} /> Nouveau client</Button>
      </div>

      {debtors > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <button onClick={() => setFilter("debtors")} className="text-left p-4 rounded-2xl bg-white border border-slate-200 hover:border-slate-400 transition">
            <div className="text-[11px] uppercase font-semibold text-slate-500">Créances clients</div>
            <div className="text-xl font-black text-slate-900 mt-0.5">{fmtCurrency(totalDue)}</div>
            <div className="text-xs text-slate-500">{debtors} client{debtors > 1 ? "s" : ""} débiteur{debtors > 1 ? "s" : ""}</div>
          </button>
          <button onClick={() => setFilter("overdue")} className={`text-left p-4 rounded-2xl border transition ${lateCount ? "bg-rose-50 border-rose-200 hover:border-rose-400" : "bg-white border-slate-200"}`}>
            <div className="text-[11px] uppercase font-semibold text-rose-600">En retard de paiement</div>
            <div className="text-xl font-black text-rose-700 mt-0.5">{fmtCurrency(totalLate)}</div>
            <div className="text-xs text-rose-600">{lateCount} client{lateCount > 1 ? "s" : ""} à relancer</div>
          </button>
          <div className="p-4 rounded-2xl bg-white border border-slate-200">
            <div className="text-[11px] uppercase font-semibold text-slate-500">Rappels automatiques</div>
            <div className="text-sm font-bold text-slate-900 mt-1">{reminderLabel(shopSettings.debtReminderDays ?? 3)}</div>
            <div className="text-xs text-slate-500">Délai de paiement proposé : {shopSettings.creditDefaultDays ?? 30} jours · réglable dans Paramètres et par client</div>
          </div>
        </div>
      )}

      {/* Recherche et filtre */}
      <Card className="p-3 sm:p-4">
        <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_16rem] gap-2 sm:gap-3">
          <div className="relative min-w-0">
            <IconSearch size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className={inputClass + " pl-9 pr-9"} placeholder="Nom, téléphone ou adresse…" value={search} onChange={e => setSearch(e.target.value)} />
            {search && <button onClick={() => setSearch("")} aria-label="Effacer la recherche" className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"><IconClose size={14} /></button>}
          </div>
          <select aria-label="Filtrer les clients" className={inputClass + " min-w-0"} value={filter} onChange={e => setFilter(e.target.value as DebtFilter)}>
            <option value="all">Tous les clients</option>
            <option value="debtors">Clients qui doivent de l'argent ({debtors})</option>
            <option value="overdue">En retard de paiement ({lateCount})</option>
          </select>
        </div>
        {(q || filter !== "all") && <p className="text-xs text-slate-500 mt-2">{filtered.length} résultat{filtered.length > 1 ? "s" : ""}</p>}
      </Card>

      {/* Tableau (ordinateur) */}
      <Card className="overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr className="text-left text-slate-600 uppercase text-xs border-b border-slate-200">
                <th className="py-3 px-4">Nom</th>
                <th className="py-3 px-4">Téléphone</th>
                <th className="py-3 px-4 hidden xl:table-cell">Adresse</th>
                <th className="py-3 px-4 text-right hidden lg:table-cell">Achats cumulés</th>
                <th className="py-3 px-4 text-right">Solde dû</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(c => (
                <tr key={c.id} className={`border-b border-slate-100 last:border-0 hover:bg-slate-50/60 ${late(c) ? "bg-rose-50/40" : ""}`}>
                  <td className="py-3 px-4 font-semibold">{c.name}
                    {c.reminderEveryDays != null && <div className="text-[10px] font-normal text-slate-400">Rappel : {reminderLabel(c.reminderEveryDays).toLowerCase()}</div>}</td>
                  <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{c.phone || "—"}</td>
                  <td className="py-3 px-4 text-slate-600 hidden xl:table-cell">{c.address}</td>
                  <td className="py-3 px-4 text-right hidden lg:table-cell"><Badge tone="emerald">{fmtCurrency(c.totalPurchases)}</Badge></td>
                  <td className="py-3 px-4 text-right">{debtCell(c)}{c.creditLimit != null && <div className="text-[10px] text-slate-400">plafond {fmtCurrency(c.creditLimit)}</div>}</td>
                  <td className="py-3 px-4 text-right">
                    <div className="flex flex-wrap justify-end items-center gap-1">
                      {actions(c)}
                      <button onClick={() => openEdit(c)} className="p-2 rounded-lg hover:bg-slate-100 inline-flex" title="Modifier" aria-label={`Modifier ${c.name}`}><IconEdit size={16} /></button>
                      <button onClick={() => remove(c)} className="p-2 rounded-lg hover:bg-rose-50 text-rose-600 inline-flex" title="Supprimer" aria-label={`Supprimer ${c.name}`}><IconTrash size={16} /></button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length === 0 && <EmptyState title={q || filter !== "all" ? "Aucun résultat" : "Aucun client"} subtitle={q ? "Essayez une autre recherche" : undefined} />}
      </Card>

      {/* Cartes (téléphone) */}
      <div className="md:hidden space-y-3">
        {filtered.length === 0 && <Card className="p-6"><EmptyState title={q || filter !== "all" ? "Aucun résultat" : "Aucun client"} subtitle={q ? "Essayez une autre recherche" : undefined} /></Card>}
        {filtered.map(c => (
          <Card key={c.id} className={`p-4 ${late(c) ? "border-rose-200" : ""}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-bold text-slate-900 break-words">{c.name}</div>
                {c.phone && <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} className="text-xs text-slate-600 mt-0.5 inline-flex items-center gap-1"><IconPhone size={12} /> {c.phone}</a>}
                {c.address && <div className="text-xs text-slate-500 break-words">{c.address}</div>}
                <div className="text-[11px] text-slate-400 mt-1">Achats : {fmtCurrency(c.totalPurchases)}</div>
              </div>
              <div className="text-right flex-shrink-0">{debtCell(c)}</div>
            </div>
            <div className="flex gap-2 pt-3 mt-3 border-t border-slate-100">
              {actions(c, true)}
              <button onClick={() => openEdit(c)} className="flex-1 flex items-center justify-center gap-1.5 py-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition active:scale-[.97]" aria-label={`Modifier ${c.name}`}><IconEdit size={14} /> {owes(c) ? "" : "Modifier"}</button>
              <button onClick={() => remove(c)} className="flex items-center justify-center px-3 py-2.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 transition active:scale-[.97]" aria-label={`Supprimer ${c.name}`}><IconTrash size={14} /></button>
            </div>
          </Card>
        ))}
      </div>

      {/* Fiche client */}
      <Modal open={open} onClose={() => setOpen(false)} title={editing ? "Modifier le client" : "Nouveau client"}
        footer={<div className="flex flex-col-reverse sm:flex-row justify-end gap-2"><Button variant="ghost" onClick={() => setOpen(false)}>Annuler</Button><Button onClick={save}>{editing ? "Enregistrer" : "Créer le client"}</Button></div>}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2"><Field label="Nom complet *"><input autoFocus className={inputClass} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Ex : Aminata Diop" /></Field></div>
          <Field label="Téléphone" hint="Avec l'indicatif (+221…) pour WhatsApp."><input type="tel" inputMode="tel" className={inputClass} value={form.phone} onChange={e => setForm({ ...form, phone: e.target.value })} placeholder="+221 77 000 00 00" /></Field>
          <Field label="E-mail"><input type="email" inputMode="email" className={inputClass} value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} placeholder="Facultatif" /></Field>
          <div className="sm:col-span-2"><Field label="Adresse"><input className={inputClass} value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} placeholder="Facultatif" /></Field></div>
          <Field label="Plafond de crédit" hint={shopSettings.allowCredit ? "Vide = illimité." : "Le crédit est désactivé dans les paramètres."}>
            <input type="text" inputMode="decimal" className={inputClass} placeholder="Illimité" value={form.creditLimit} onChange={e => setForm({ ...form, creditLimit: e.target.value })} />
          </Field>
          <Field label="Rappel des créances" hint="Fréquence à laquelle on vous rappelle que ce client vous doit de l'argent.">
            <select className={inputClass} value={form.reminder} onChange={e => setForm({ ...form, reminder: e.target.value })}>
              <option value="">Réglage de la boutique ({reminderLabel(shopSettings.debtReminderDays ?? 3).toLowerCase()})</option>
              {REMINDER_CHOICES.map(r => <option key={r.value} value={String(r.value)}>{r.label}</option>)}
            </select>
          </Field>
        </div>
      </Modal>

      {/* Relance */}
      <Modal open={!!dunFor} onClose={() => setDunFor(null)} title={dunFor ? `Relancer ${dunFor.name}` : "Relancer"}>
        {dunFor && (
          <div className="space-y-4">
            <div className={`p-3 rounded-xl text-sm ${late(dunFor) ? "bg-rose-50 text-rose-800" : "bg-amber-50 text-amber-900"}`}>
              Doit <b>{fmtCurrency(dunFor.balance ?? 0)}</b>
              {late(dunFor) ? <> dont <b>{fmtCurrency(dunFor.overdueAmount ?? 0)}</b> en retard{dunFor.nextDueDate && <> (échéance du {fmtDate(dunFor.nextDueDate)}, {Math.max(0, Math.round((new Date(today).getTime() - new Date(dunFor.nextDueDate).getTime()) / 86400000))} j)</>}</>
                : dunFor.nextDueDate && <> · à payer avant le {fmtDate(dunFor.nextDueDate)}</>}
              {dunFor.lastDunnedAt && <div className="text-xs mt-1 opacity-80">Dernière relance le {fmtDate(dunFor.lastDunnedAt.slice(0, 10))} ({dunFor.dunningCount} au total)</div>}
            </div>
            <Field label="Message">
              <textarea rows={5} className={inputClass + " resize-y"} value={dunText} onChange={e => setDunText(e.target.value)} />
            </Field>
            {!dunFor.phone && <p className="text-xs text-rose-600">Aucun numéro enregistré : ajoutez-le dans la fiche du client pour l'envoyer par WhatsApp ou SMS.</p>}
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => sendDunning("whatsapp")} className="!bg-emerald-600 hover:!bg-emerald-700" disabled={!dunFor.phone}>WhatsApp</Button>
              <Button variant="outline" onClick={() => sendDunning("sms")} disabled={!dunFor.phone}>SMS</Button>
              <Button variant="outline" onClick={() => sendDunning("call")} disabled={!dunFor.phone}><IconPhone size={14} /> Appeler</Button>
              <Button variant="ghost" onClick={() => sendDunning("other")}>Copier le message</Button>
            </div>
            <p className="text-[11px] text-slate-500">La relance s'ouvre sur cet appareil (WhatsApp, SMS ou téléphone) ; elle est notée dans la fiche du client et repousse le prochain rappel.</p>
          </div>
        )}
      </Modal>

      {settleFor && <SettleModal customer={customers.find(c => c.id === settleFor.id) ?? settleFor} onClose={() => setSettleFor(null)} />}
    </div>
  );
}
