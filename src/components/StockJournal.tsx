import { useCallback, useEffect, useState } from "react";
import { api, errMsg } from "../api";
import { useStore } from "../store";
import { StockMovement, StockMovementType } from "../types";
import { Badge, Button, Card, EmptyState, inputClass, SearchSelect } from "./ui";

export const MOVEMENT_LABELS: Record<StockMovementType, string> = {
  sale: "Vente", sale_return: "Retour client", purchase: "Achat", purchase_cancel: "Achat annulé",
  loss: "Perte", loss_cancel: "Perte annulée", inventory: "Inventaire", adjustment: "Ajustement", initial: "Stock initial",
};

const TONES: Record<StockMovementType, "slate" | "emerald" | "rose" | "amber" | "sky"> = {
  sale: "sky", sale_return: "emerald", purchase: "emerald", purchase_cancel: "rose",
  loss: "rose", loss_cancel: "emerald", inventory: "amber", adjustment: "slate", initial: "slate",
};

const PER_PAGE = 30;

/** Journal des mouvements de stock : qui, quand, pourquoi, stock avant / après. Données lues sur le serveur (filtrées et paginées). */
export default function StockJournal() {
  const { products } = useStore();
  const [rows, setRows] = useState<StockMovement[]>([]);
  const [total, setTotal] = useState(0);
  const [lastPage, setLastPage] = useState(1);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [type, setType] = useState("");
  const [productId, setProductId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");


  const load = useCallback(async () => {
    setLoading(true); setError("");
    const p = new URLSearchParams({ page: String(page), perPage: String(PER_PAGE) });
    if (type) p.set("type", type);
    if (productId) p.set("productId", productId);
    if (from) p.set("from", from);
    if (to) p.set("to", to);
    try {
      const r = await api<{ data: StockMovement[]; total: number; lastPage: number }>("GET", `/stock-movements?${p}`);
      setRows(r.data); setTotal(r.total); setLastPage(r.lastPage);
    } catch (e) { setError(errMsg(e)); }
    setLoading(false);
  }, [page, type, productId, from, to]);

  // `products` est rechargé après chaque opération qui touche au stock (vente, achat, ajustement…) → le journal reste à jour
  useEffect(() => { void load(); }, [load, products]);

  const reset = () => { setType(""); setProductId(""); setFrom(""); setTo(""); setPage(1); };
  const filtered = !!(type || productId || from || to);
  const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

  return (
    <div className="space-y-4">
      <Card className="p-3 sm:p-4">
        {/* Filtres : une colonne sur téléphone, deux sur tablette, une ligne sur grand écran */}
        <div className="grid grid-cols-2 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,0.8fr)] gap-2 sm:gap-3">
          <label className="col-span-2 lg:col-span-1 min-w-0">
            <span className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Produit</span>
            <SearchSelect value={productId} onChange={v => { setProductId(v); setPage(1); }} allLabel="Tous les produits" placeholder="Rechercher un produit…"
              options={products.map(p => ({ value: p.id, label: p.name }))} />
          </label>
          <label className="col-span-2 lg:col-span-1 min-w-0">
            <span className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Type</span>
            <select className={inputClass + " min-w-0"} value={type} onChange={e => { setType(e.target.value); setPage(1); }} aria-label="Type de mouvement">
              <option value="">Tous les types</option>
              {(Object.keys(MOVEMENT_LABELS) as StockMovementType[]).map(t => <option key={t} value={t}>{MOVEMENT_LABELS[t]}</option>)}
            </select>
          </label>
          <label className="min-w-0">
            <span className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Du</span>
            <input type="date" lang="fr-FR" className={inputClass + " min-w-0"} value={from} onChange={e => { setFrom(e.target.value); setPage(1); }} aria-label="Du" />
          </label>
          <label className="min-w-0">
            <span className="block text-[11px] font-semibold text-slate-500 uppercase mb-1">Au</span>
            <input type="date" lang="fr-FR" className={inputClass + " min-w-0"} value={to} onChange={e => { setTo(e.target.value); setPage(1); }} aria-label="Au" />
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 mt-3 pt-3 border-t border-slate-100 text-xs text-slate-500">
          <span><b className="text-slate-900">{total}</b> mouvement{total > 1 ? "s" : ""}{loading && " · chargement…"}</span>
          {filtered && <button onClick={reset} className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700">Effacer les filtres</button>}
        </div>
      </Card>

      {error && <Card className="p-4 text-sm text-rose-700 bg-rose-50 border-rose-200">{error} <button className="underline ml-2" onClick={() => void load()}>Réessayer</button></Card>}

      {/* Téléphone : cartes */}
      <div className="md:hidden space-y-2">
        {rows.map(m => (
          <Card key={m.id} className="p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 break-words">{m.productName}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{fmtDateTime(m.date)} · {m.userName}</div>
              </div>
              <div className={`text-right font-black flex-shrink-0 ${m.quantity > 0 ? "text-emerald-700" : m.quantity < 0 ? "text-rose-700" : "text-slate-500"}`}>
                {m.quantity > 0 ? "+" : ""}{m.quantity}
                <div className="text-[11px] font-normal text-slate-500">{m.stockBefore} → <b className="text-slate-900">{m.stockAfter}</b></div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 mt-2 text-xs text-slate-600">
              <Badge tone={TONES[m.type]}>{MOVEMENT_LABELS[m.type] ?? m.type}</Badge>
              {m.referenceLabel && <span className="font-mono">{m.referenceLabel}</span>}
              {m.reason && <span className="break-words">{m.reason}</span>}
            </div>
          </Card>
        ))}
        {!loading && rows.length === 0 && !error && <Card className="p-4"><EmptyState title="Aucun mouvement" subtitle={filtered ? "Modifiez les filtres" : "Les ventes, achats, pertes et ajustements apparaîtront ici"} /></Card>}
      </div>

      <Card className="p-0 overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr className="text-left text-slate-600 uppercase text-xs border-b border-slate-200">
                <th className="py-3 px-4">Date</th><th className="py-3 px-4">Produit</th><th className="py-3 px-4">Type</th>
                <th className="py-3 px-4 text-right">Variation</th><th className="py-3 px-4 text-right hidden sm:table-cell">Avant → Après</th>
                <th className="py-3 px-4 hidden lg:table-cell">Motif / référence</th><th className="py-3 px-4 hidden md:table-cell">Par</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(m => (
                <tr key={m.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                  <td className="py-2.5 px-4 text-xs text-slate-600 whitespace-nowrap">{fmtDateTime(m.date)}</td>
                  <td className="py-2.5 px-4 font-semibold">{m.productName}</td>
                  <td className="py-2.5 px-4"><Badge tone={TONES[m.type]}>{MOVEMENT_LABELS[m.type] ?? m.type}</Badge></td>
                  <td className={`py-2.5 px-4 text-right font-bold ${m.quantity > 0 ? "text-emerald-700" : m.quantity < 0 ? "text-rose-700" : "text-slate-500"}`}>
                    {m.quantity > 0 ? "+" : ""}{m.quantity}
                  </td>
                  <td className="py-2.5 px-4 text-right text-slate-600 hidden sm:table-cell whitespace-nowrap">{m.stockBefore} → <b className="text-slate-900">{m.stockAfter}</b></td>
                  <td className="py-2.5 px-4 text-xs text-slate-600 hidden lg:table-cell">
                    {m.referenceLabel && <span className="font-mono mr-1">{m.referenceLabel}</span>}{m.reason}
                  </td>
                  <td className="py-2.5 px-4 text-xs text-slate-600 hidden md:table-cell">{m.userName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && rows.length === 0 && !error && <EmptyState title="Aucun mouvement" subtitle={filtered ? "Modifiez les filtres" : "Les ventes, achats, pertes et ajustements apparaîtront ici"} />}
      </Card>

      {lastPage > 1 && (
        <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3 text-sm">
          <Button variant="outline" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>← Précédent</Button>
          <span className="text-slate-600">Page <b>{page}</b> / {lastPage}</span>
          <Button variant="outline" disabled={page >= lastPage || loading} onClick={() => setPage(p => p + 1)}>Suivant →</Button>
        </div>
      )}
    </div>
  );
}
