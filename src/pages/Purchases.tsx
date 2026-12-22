import { useState } from "react";
import { useStore, fmtCurrency, fmtDate } from "../store";
import { Product, Purchase } from "../types";
import { Card, Button, Modal, Field, inputClass, EmptyState, Badge, SearchSelect } from "../components/ui";
import { IconPlus, IconTrash, IconSearch, IconDownload, IconEdit } from "../components/Icons";
import { useToast, useConfirm } from "../components/ui";
import { parseNum } from "../utils/packs";
import jsPDF from "jspdf";

function PriceMode({ value, onChange }: { value: "ht" | "ttc"; onChange: (m: "ht" | "ttc") => void }) {
  return (
    <div className="inline-flex mt-1 rounded-md border border-slate-200 overflow-hidden text-[10px] font-bold" role="group" aria-label="Le prix saisi est">
      {(["ht", "ttc"] as const).map(m => (
        <button key={m} type="button" onClick={() => onChange(m)} className={`px-2 py-0.5 ${value === m ? "bg-slate-900 text-white" : "bg-white text-slate-600"}`}>{m.toUpperCase()}</button>
      ))}
    </div>
  );
}

/**
 * Ligne de saisie (champs texte : aucune valeur par défaut imposée). Le prix peut être saisi HT ou TTC, à l'unité
 * ou par conditionnement (carton, sac…) ; le serveur reçoit des unités de détail et recalcule tout (HT, TVA, TTC).
 */
interface Line {
  productId: string; name: string; unit: string; packUnit: string | null; packSize: number | null;
  buyUnit: "unit" | "pack"; qty: string; price: string; taxRate: string; priceMode: "ht" | "ttc";
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
function calc(l: Line) {
  const q = parseNum(l.qty) ?? 0, price = parseNum(l.price) ?? 0, rate = parseNum(l.taxRate) ?? 0;
  const per = l.buyUnit === "pack" && l.packSize ? l.packSize : 1;
  const priceHt = l.priceMode === "ttc" ? price / (1 + rate / 100) : price;  // par unité d'achat
  const ht = r2(q * priceHt);
  const ttc = r2(ht * (1 + rate / 100));
  return { units: Math.round(q * per * 1000) / 1000, unitPrice: price / per, rate, ht, ttc, tax: r2(ttc - ht) };
}

export default function Purchases() {
  const { products, purchases, suppliers, shopSettings: ss, currentUser, requestOrExec } = useStore();
  const { push } = useToast();
  const confirm = useConfirm();

  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [items, setItems] = useState<Line[]>([]);

  const totals = items.reduce((a, l) => { const c = calc(l); return { ht: a.ht + c.ht, ttc: a.ttc + c.ttc }; }, { ht: 0, ttc: 0 });
  const total = r2(totals.ttc);
  const filteredProducts = products.filter(p => p.name.toLowerCase().includes(search.toLowerCase()));
  const isEditing = !!editingId;

  const openAdd = () => { setEditingId(null); setItems([]); setSupplierId(""); setSearch(""); setOpen(true); };
  const openEditModal = (p: Purchase) => {
    setEditingId(p.id);
    setItems(p.items.map(i => {
      const prod = products.find(x => x.id === i.productId);
      return { productId: i.productId, name: i.name, unit: prod?.unit || "unité", packUnit: prod?.packUnit ?? null, packSize: prod?.packSize ?? null,
        buyUnit: "unit" as const, qty: String(i.quantity), price: String(i.price), taxRate: i.taxRate ? String(i.taxRate) : "", priceMode: "ht" as const };
    }));
    setSupplierId(p.supplierId); setSearch(""); setOpen(true);
  };
  const closeModal = () => { setOpen(false); setEditingId(null); };

  /** Ajoute un produit ; s'il a un conditionnement de gros, l'achat est proposé par carton/sac. */
  const addItem = (p: Product) => {
    const hasPack = !!(p.packUnit && (p.packSize ?? 0) > 0);
    const rate = p.taxRate ?? ss.taxRate;
    const cost = hasPack ? r2(p.cost * (p.packSize as number)) : p.cost;
    setItems(it => [...it, {
      productId: p.id, name: p.name, unit: p.unit || "unité", packUnit: hasPack ? p.packUnit! : null, packSize: hasPack ? p.packSize! : null,
      buyUnit: hasPack ? "pack" : "unit", qty: "", price: cost > 0 ? String(cost) : "", taxRate: rate ? String(rate) : "", priceMode: "ht",
    }]);
  };
  /** Change l'unité d'achat d'une ligne en convertissant le prix saisi. */
  const switchUnit = (idx: number, to: "unit" | "pack") => setItems(it => it.map((l, i) => {
    if (i !== idx || l.buyUnit === to || !l.packSize) return l;
    const p = parseNum(l.price);
    const price = p == null ? l.price : String(r2(to === "pack" ? p * l.packSize : p / l.packSize));
    return { ...l, buyUnit: to, price };
  }));
  const updateItem = (idx: number, patch: Partial<Line>) => setItems(it => it.map((item, i) => i === idx ? { ...item, ...patch } : item));
  const removeItem = (idx: number) => setItems(it => it.filter((_, i) => i !== idx));

  const save = async () => {
    if (!supplierId || items.length === 0) return push("Fournisseur et articles requis", "error");
    const supplier = suppliers.find(s => s.id === supplierId)!;
    if (items.some(i => !((parseNum(i.qty) ?? 0) > 0))) return push("Chaque ligne doit avoir une quantité supérieure à 0", "error");
    if (items.some(i => parseNum(i.price) == null)) return push("Indiquez le prix d'achat de chaque ligne", "error");
    if (items.some(i => (parseNum(i.taxRate) ?? 0) > 100)) return push("La TVA doit être comprise entre 0 et 100 %", "error");
    const tot = total;
    // Le serveur reçoit toujours des unités de détail : un carton de 12 acheté 6 000 = 12 unités à 500.
    const payloadItems = items.map(i => { const c = calc(i); return { productId: i.productId, name: i.name, quantity: c.units, price: r2(c.unitPrice), taxRate: c.rate, priceMode: i.priceMode }; });
    if (isEditing) {
      const ok = await requestOrExec({
        kind: "purchase.update", module: "Achats", action: "Modifier un bon d'achat",
        description: `Modification du bon ${items.length} articles — ${fmtCurrency(tot)} chez ${supplier.name}`,
        details: { fournisseur: supplier.name, articles: String(items.length), total: fmtCurrency(tot) },
        payload: { id: editingId!, data: { items: payloadItems, supplierId: supplier.id } },
      });
      if (ok === "error") return;
    push(ok === "done" ? "Bon d'achat modifié" : "Action en attente de validation");
    } else {
      const ok = await requestOrExec({
        kind: "purchase.add", module: "Achats", action: "Nouvel achat fournisseur",
        description: `Achat de ${items.length} articles chez ${supplier.name} — ${fmtCurrency(tot)}`,
        details: { fournisseur: supplier.name, articles: String(items.length), total: fmtCurrency(tot) },
        payload: { items: payloadItems, supplierId: supplier.id },
      });
      if (ok === "error") return;
    push(ok === "done" ? "Achat enregistré et stocks mis à jour" : "Action en attente de validation");
    }
    closeModal();
  };

  const handleDelete = async (p: Purchase) => {
    const ok = await confirm({ title: "Supprimer le bon d'achat", message: `Voulez-vous vraiment supprimer le bon « ${p.reference || p.id} » du fournisseur ${p.supplierName} ?`, confirmLabel: "Supprimer", variant: "danger" });
    if (!ok) return;
    const ok2 = await requestOrExec({
      kind: "purchase.delete", module: "Achats", action: "Supprimer un bon d'achat",
      description: `Suppression du bon ${p.reference || p.id} — ${p.supplierName}`,
      details: { référence: p.reference || p.id, fournisseur: p.supplierName, total: fmtCurrency(p.total) },
      payload: { id: p.id },
    });
    if (ok2 === "error") return;
    push(ok2 === "done" ? "Bon d'achat supprimé" : "Action en attente de validation");
  };

  const exportPDF = (purchase: Purchase) => {
    const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
    const pageW = 210;
    const M = 15; // marge
    const shopName = ss.name || "Hi-Market";
    const cur = ss.currency || "FCFA";
    const ref = purchase.reference || purchase.id;
    // Formateur avec espace normal comme séparateur de milliers (évite le caractère spécial mal rendu en PDF)
    const nf = (n: number) => Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
    const supplier = suppliers.find(s => s.id === purchase.supplierId);

    // ---- En-tête : identité du commerce (gauche) + logo optionnel
    let headerX = M;
    if (ss.logo) {
      try {
        const fmt = ss.logo.includes("image/png") ? "PNG" : "JPEG";
        doc.addImage(ss.logo, fmt, M, 14, 16, 16);
        headerX = M + 20;
      } catch { /* logo invalide ignoré */ }
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.setTextColor(15, 23, 42);
    doc.text(shopName, headerX, 22);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    let hy = 28;
    // Sous le nom : IFU et RCCM (au lieu du type de commerce)
    const idParts = [ss.ifu ? "IFU : " + ss.ifu : "", ss.rccm ? "RCCM : " + ss.rccm : ""].filter(Boolean);
    if (idParts.length) { doc.text(idParts.join("  ·  "), headerX, hy); hy += 4.5; }
    const contactParts = [ss.phone ? "Tél: " + ss.phone : "", ss.phone2, ss.email ? "Email: " + ss.email : ""].filter(Boolean);
    if (contactParts.length) { doc.text(contactParts.join(" · "), headerX, hy); hy += 4.5; }
    if (ss.address) { doc.text([ss.address, ss.city, ss.country].filter(Boolean).join(", "), headerX, hy); hy += 4.5; }

    // ---- Bloc "BON D'ACHAT" (droite, fond bleu nuit)
    const boxW = 60, boxX = pageW - M - boxW;
    doc.setFillColor(15, 23, 42);
    doc.roundedRect(boxX, 14, boxW, 24, 2, 2, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("BON D'ACHAT", boxX + boxW - 4, 22, { align: "right" });
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text("N° : " + ref, boxX + boxW - 4, 29, { align: "right" });
    doc.text("Date : " + fmtDate(purchase.date), boxX + boxW - 4, 34, { align: "right" });

    // ---- Ligne de séparation
    let y = Math.max(hy + 2, 44);
    doc.setDrawColor(15, 23, 42);
    doc.setLineWidth(0.6);
    doc.line(M, y, pageW - M, y);
    y += 8;

    // ---- Bloc Fournisseur
    doc.setFont("helvetica", "bold");
    doc.setFontSize(10);
    doc.setTextColor(71, 85, 105);
    doc.text("FOURNISSEUR", M, y);
    y += 5.5;
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(purchase.supplierName, M, y);
    if (supplier) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(71, 85, 105);
      const supLine = [supplier.contact, supplier.phone, supplier.address].filter(Boolean).join(" · ");
      if (supLine) { y += 5; doc.text(supLine, M, y); }
    }
    y += 10;

    // ---- En-tête du tableau
    const colDesX = M + 3;
    const colQteX = 100;
    const colPuX = 128;
    const colTvaX = 146;
    const colTotX = pageW - M - 3;
    doc.setFillColor(241, 245, 249);
    doc.rect(M, y - 5, pageW - 2 * M, 9, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text("Désignation", colDesX, y);
    doc.text("Qté", colQteX, y, { align: "right" });
    doc.text(`PU HT`, colPuX, y, { align: "right" });
    doc.text(`TVA`, colTvaX, y, { align: "right" });
    doc.text(`Total TTC (${cur})`, colTotX, y, { align: "right" });
    y += 9;

    // ---- Lignes du tableau (zébrées)
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    purchase.items.forEach((it, idx) => {
      if (y > 262) { doc.addPage(); y = 20; }
      if (idx % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(M, y - 4.5, pageW - 2 * M, 7, "F");
      }
      doc.setTextColor(30, 41, 59);
      doc.text(it.name.length > 52 ? it.name.slice(0, 51) + "…" : it.name, colDesX, y);
      doc.text(String(it.quantity), colQteX, y, { align: "right" });
      doc.text(nf(it.price), colPuX, y, { align: "right" });
      doc.text(`${it.taxRate ?? 0} %`, colTvaX, y, { align: "right" });
      doc.setFont("helvetica", "bold");
      doc.text(nf(it.totalTtc ?? it.total), colTotX, y, { align: "right" });
      doc.setFont("helvetica", "normal");
      y += 7;
    });

    // ligne de fin de tableau
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.3);
    doc.line(M, y - 2, pageW - M, y - 2);

    // ---- Bloc Total (droite)
    y += 4;
    const totW = 85, totX = pageW - M - totW;
    doc.setFillColor(241, 245, 249);
    doc.rect(totX, y, totW, 7, "F");
    doc.setTextColor(71, 85, 105);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.text("Nombre d'articles", totX + 4, y + 4.7);
    doc.setTextColor(15, 23, 42);
    doc.text(String(purchase.items.length), totX + totW - 4, y + 4.7, { align: "right" });
    y += 7;
    if (purchase.totalHt != null) {
      doc.setFillColor(248, 250, 252);
      doc.rect(totX, y, totW, 14, "F");
      doc.setTextColor(71, 85, 105);
      doc.text("Total HT", totX + 4, y + 4.7);
      doc.text("TVA", totX + 4, y + 10.7);
      doc.setTextColor(15, 23, 42);
      doc.text(nf(purchase.totalHt) + " " + cur, totX + totW - 4, y + 4.7, { align: "right" });
      doc.text(nf(purchase.totalTax ?? 0) + " " + cur, totX + totW - 4, y + 10.7, { align: "right" });
      y += 14;
    }

    doc.setFillColor(15, 23, 42);
    doc.roundedRect(totX, y, totW, 11, 1.5, 1.5, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    doc.text("TOTAL TTC", totX + 4, y + 7);
    doc.setFontSize(11);
    doc.text(nf(purchase.total) + " " + cur, totX + totW - 4, y + 7, { align: "right" });
    y += 16;

    // ---- Gestionnaire (à gauche, en face du bloc total)
    const mgr = purchase.managerName || currentUser?.name || "";
    if (mgr) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9.5);
      doc.setTextColor(71, 85, 105);
      doc.text("Établi par : ", M, y);
      const lblW = doc.getTextWidth("Établi par : ");
      doc.setFont("helvetica", "bold");
      doc.setTextColor(15, 23, 42);
      doc.text(mgr, M + lblW, y);
    }
    y += 12;

    // ---- Zone de signatures
    if (y > 248) { doc.addPage(); y = 30; }
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.3);
    const sigW = 70;
    // Fournisseur (gauche)
    doc.line(M, y + 14, M + sigW, y + 14);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text("Le Fournisseur", M, y + 19);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(148, 163, 184);
    doc.text(purchase.supplierName, M, y + 23.5);
    // Gestionnaire (droite)
    doc.line(pageW - M - sigW, y + 14, pageW - M, y + 14);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(15, 23, 42);
    doc.text("Le Gestionnaire", pageW - M - sigW, y + 19);
    if (mgr) {
      doc.setFont("helvetica", "normal");
      doc.setTextColor(148, 163, 184);
      doc.text(mgr, pageW - M - sigW, y + 23.5);
    }

    // ---- Pied de page
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `Bon d'achat généré par ${shopName} © ${new Date().getFullYear()}`,
      pageW / 2,
      288,
      { align: "center" }
    );

    doc.save(`${ref}.pdf`);
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900">Achats fournisseurs</h1>
          <p className="text-slate-500 text-xs sm:text-sm mt-1">{purchases.length} achat{purchases.length > 1 ? "s" : ""} · Total : <b>{fmtCurrency(purchases.reduce((a, b) => a + b.total, 0))}</b></p>
        </div>
        <Button onClick={openAdd} className="w-full sm:w-auto"><IconPlus size={16} /> Nouvel achat</Button>
      </div>

      {/* ── Desktop table (hidden on mobile) ── */}
      <Card className="overflow-hidden hidden md:block">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50">
              <tr className="text-left text-slate-600 uppercase text-xs border-b border-slate-200">
                <th className="py-3 px-4">Référence</th>
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Fournisseur</th>
                <th className="py-3 px-4 hidden lg:table-cell">Gestionnaire</th>
                <th className="py-3 px-4 text-right hidden xl:table-cell">Articles</th>
                <th className="py-3 px-4 text-right">Total TTC</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {purchases.map(p => (
                <tr key={p.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60">
                  <td className="py-3 px-4 font-mono text-xs font-semibold">{p.reference || p.id}</td>
                  <td className="py-3 px-4 text-slate-600">{fmtDate(p.date)}</td>
                  <td className="py-3 px-4"><Badge>{p.supplierName}</Badge></td>
                  <td className="py-3 px-4 text-slate-600 hidden lg:table-cell">{p.managerName || "—"}</td>
                  <td className="py-3 px-4 text-right hidden xl:table-cell">{p.items.length}</td>
                  <td className="py-3 px-4 text-right font-bold">{fmtCurrency(p.total)}{p.totalHt != null && <div className="text-[10px] font-normal text-slate-400">HT {fmtCurrency(p.totalHt)} · TVA {fmtCurrency(p.totalTax ?? 0)}</div>}</td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button onClick={() => openEditModal(p)} className="p-2 rounded-lg hover:bg-slate-100 text-slate-600 inline-flex" title="Modifier"><IconEdit size={16} /></button>
                    <button onClick={() => exportPDF(p)} className="p-2 rounded-lg hover:bg-slate-100 text-slate-600 inline-flex" title="Télécharger PDF"><IconDownload size={16} /></button>
                    <button onClick={() => handleDelete(p)} className="p-2 rounded-lg hover:bg-rose-50 text-rose-600 inline-flex" title="Supprimer"><IconTrash size={16} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {purchases.length === 0 && <EmptyState title="Aucun achat" subtitle="Enregistrez vos commandes fournisseurs ici" />}
      </Card>

      {/* ── Mobile cards (hidden on desktop) ── */}
      <div className="md:hidden space-y-3">
        {purchases.length === 0 && (
          <Card className="p-6"><EmptyState title="Aucun achat" subtitle="Enregistrez vos commandes fournisseurs ici" /></Card>
        )}
        {purchases.map(p => (
          <Card key={p.id} className="p-4 space-y-3">
            {/* Row 1: ref + total */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-mono text-xs font-bold text-slate-900">{p.reference || p.id}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{fmtDate(p.date)}</div>
              </div>
              <div className="text-right flex-shrink-0">
                <div className="text-base font-black text-slate-900">{fmtCurrency(p.total)}</div>
                <div className="text-[11px] text-slate-500">{p.items.length} article{p.items.length > 1 ? "s" : ""}</div>
              </div>
            </div>
            {/* Row 2: supplier badge + manager */}
            <div className="flex items-center justify-between gap-2">
              <Badge>{p.supplierName}</Badge>
              {p.managerName && <span className="text-[11px] text-slate-500">Gest. : <b className="text-slate-700">{p.managerName}</b></span>}
            </div>
            {/* Row 3: actions */}
            <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
              <button onClick={() => openEditModal(p)} className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition active:scale-[.97]">
                <IconEdit size={14} /> Modifier
              </button>
              <button onClick={() => exportPDF(p)} className="flex-1 flex items-center justify-center gap-1.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold transition active:scale-[.97]">
                <IconDownload size={14} /> PDF
              </button>
              <button onClick={() => handleDelete(p)} className="flex items-center justify-center p-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 transition active:scale-[.97]">
                <IconTrash size={14} />
              </button>
            </div>
          </Card>
        ))}
      </div>

      {/* ── Add / Edit modal ── */}
      <Modal
        open={open}
        onClose={closeModal}
        title={isEditing ? "Modifier le bon d'achat" : "Nouvel achat fournisseur"}
        size="lg"
        footer={
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="text-slate-900">
              <div className="text-lg font-black">Total TTC : {fmtCurrency(total)}</div>
              <div className="text-xs text-slate-500">HT {fmtCurrency(r2(totals.ht))} · TVA {fmtCurrency(r2(totals.ttc - totals.ht))}</div>
            </div>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={closeModal} className="flex-1 sm:flex-none">Annuler</Button>
              <Button variant="success" onClick={save} className="flex-1 sm:flex-none">{isEditing ? "Enregistrer" : "Enregistrer l'achat"}</Button>
            </div>
          </div>
        }
      >
        {/* Supplier + Reference */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
          <Field label="Fournisseur">
            <SearchSelect value={supplierId} onChange={setSupplierId} placeholder="Choisir un fournisseur…"
              options={suppliers.map(s => ({ value: s.id, label: s.name }))} />
          </Field>
          <Field label="Référence" hint={isEditing ? "" : "Auto-générée"}>
            <input
              className={inputClass + " bg-slate-50 cursor-not-allowed"}
              value={isEditing ? (purchases.find(p => p.id === editingId)?.reference || "") : `BA-${new Date().getFullYear()}-${String(purchases.length + 1).padStart(4, "0")}`}
              readOnly disabled
            />
          </Field>
        </div>

        {/* Product search */}
        <div className="relative mb-3">
          <IconSearch size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className={inputClass + " pl-9"} placeholder="Rechercher un produit..." value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4 max-h-40 overflow-y-auto">
          {filteredProducts.slice(0, 24).map(p => (
            <button key={p.id} onClick={() => addItem(p)} className="text-left text-xs border border-slate-200 rounded-lg p-2 hover:bg-slate-50 active:bg-slate-100 transition min-w-0">
              <div className="font-semibold truncate">{p.name}</div>
              <div className="text-slate-500 truncate">Stock : {p.stock} {p.unit}{p.packUnit && p.packSize ? ` · ${p.packUnit} de ${p.packSize}` : ""}</div>
            </button>
          ))}
          {filteredProducts.length === 0 && <p className="col-span-full text-xs text-slate-500 py-2">Aucun produit trouvé.</p>}
        </div>

        {/* Articles : une carte par ligne (lisible sur téléphone comme sur ordinateur) */}
        <div className="space-y-2">
          {items.length === 0 && <p className="text-center text-slate-500 text-sm py-6 border border-dashed border-slate-300 rounded-xl">Aucun article ajouté : touchez un produit ci-dessus.</p>}
          {items.map((it, idx) => {
            const c = calc(it);
            const packLabel = `${it.packUnit} de ${it.packSize} ${it.unit}`;
            return (
              <div key={idx} className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-slate-900 leading-snug break-words">{it.name}</div>
                    {it.buyUnit === "pack" && c.units > 0 && <div className="text-[11px] text-slate-500">= {String(c.units).replace(".", ",")} {it.unit} en stock</div>}
                  </div>
                  <div className="text-right flex-shrink-0">
                    <div className="text-sm font-bold text-slate-900">{fmtCurrency(c.ttc)}</div>
                    <div className="text-[10px] text-slate-400">HT {fmtCurrency(c.ht)}</div>
                  </div>
                  <button onClick={() => removeItem(idx)} className="p-2 -mr-1 -mt-1 text-rose-600 rounded-lg hover:bg-rose-50 flex-shrink-0" aria-label={`Retirer ${it.name}`}><IconTrash size={15} /></button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.3fr)_minmax(0,0.8fr)] gap-2 items-start">
                  <label className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">Acheté par</span>
                    {it.packSize ? (
                      <select className={inputClass + " !py-1.5 min-w-0"} value={it.buyUnit} aria-label={`Unité d'achat ${it.name}`}
                        onChange={e => switchUnit(idx, e.target.value as "unit" | "pack")}>
                        <option value="pack">{packLabel}</option>
                        <option value="unit">{it.unit} (à l'unité)</option>
                      </select>
                    ) : <div className="py-1.5 text-sm text-slate-700">{it.unit}</div>}
                  </label>
                  <label className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">Quantité</span>
                    <input type="text" inputMode="decimal" aria-label={`Quantité ${it.name}`} placeholder="Ex : 10" className={inputClass + " !py-1.5 text-right min-w-0"}
                      value={it.qty} onChange={e => updateItem(idx, { qty: e.target.value.replace(/[^\d.,]/g, "") })} />
                  </label>
                  <label className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">Prix par {it.buyUnit === "pack" ? it.packUnit : it.unit}</span>
                    <input type="text" inputMode="decimal" aria-label={`Prix ${it.name}`} placeholder="Prix d'achat" className={inputClass + " !py-1.5 text-right min-w-0"}
                      value={it.price} onChange={e => updateItem(idx, { price: e.target.value.replace(/[^\d.,]/g, "") })} />
                    <PriceMode value={it.priceMode} onChange={m => updateItem(idx, { priceMode: m })} />
                  </label>
                  <label className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase text-slate-500 mb-0.5">TVA %</span>
                    <input type="text" inputMode="decimal" aria-label={`TVA ${it.name}`} placeholder="0" className={inputClass + " !py-1.5 text-right min-w-0"}
                      value={it.taxRate} onChange={e => updateItem(idx, { taxRate: e.target.value.replace(/[^\d.,]/g, "") })} />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      </Modal>
    </div>
  );
}
