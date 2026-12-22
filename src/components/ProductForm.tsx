import { useMemo, useRef, useState, ReactNode } from "react";
import { useStore, fmtCurrency } from "../store";
import { Product, SaleMode } from "../types";
import { Button, Card, Field, inputClass, SearchSelect, useToast } from "./ui";
import { IconArrowLeft, IconCamera, IconCheck, IconPlus } from "./Icons";
import { CameraScanner } from "./scan";
import BarcodeSvg from "./BarcodeSvg";
import { api, errMsg } from "../api";
import { SALE_MODES, UNIT_SUGGESTIONS, PACK_SUGGESTIONS, parseNum, numStr, splitPacks } from "../utils/packs";

/**
 * Page d'ajout / de modification d'un produit (remplace l'ancienne fenêtre modale).
 * En création, le formulaire reste ouvert après l'enregistrement et se vide : on enchaîne les produits.
 * Tous les montants et quantités sont saisis en texte (aucun « 0 » imposé par défaut).
 */

interface FormState {
  name: string; category: string; unit: string; barcode: string; expiryDate: string;
  saleMode: SaleMode;
  price: string;        // prix de vente au détail TTC (par unité)
  packUnit: string; packSize: string; packPrice: string;
  cost: string; costPer: "unit" | "pack"; // coût d'achat HT saisi par unité ou par conditionnement
  taxRate: string;
  stockPacks: string; stockUnits: string; minStock: string;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;

function emptyForm(keep?: Partial<FormState>): FormState {
  return {
    name: "", category: "", unit: "pièce", barcode: "", expiryDate: "", saleMode: "retail",
    price: "", packUnit: "", packSize: "", packPrice: "", cost: "", costPer: "unit", taxRate: "",
    stockPacks: "", stockUnits: "", minStock: "", ...keep,
  };
}

function fromProduct(p: Product): FormState {
  const mode = p.saleMode ?? "retail";
  const hasPack = mode !== "retail" && (p.packSize ?? 0) > 0;
  const split = hasPack ? splitPacks(p.stock, p.packSize as number) : { packs: 0, rest: p.stock };
  return {
    name: p.name, category: p.category, unit: p.unit || "pièce", barcode: p.barcode ?? "", expiryDate: p.expiryDate ?? "",
    saleMode: mode, price: numStr(p.price), packUnit: p.packUnit ?? "", packSize: numStr(p.packSize), packPrice: numStr(p.packPrice),
    cost: numStr(p.cost), costPer: "unit", taxRate: numStr(p.taxRate),
    stockPacks: hasPack ? numStr(split.packs) : "", stockUnits: numStr(split.rest), minStock: numStr(p.minStock),
  };
}

/** Conversion du formulaire en données envoyées au serveur (le stock est toujours en unités de détail). */
function toPayload(f: FormState) {
  const wholesale = f.saleMode !== "retail";
  const packSize = wholesale ? parseNum(f.packSize) : null;
  const packPrice = wholesale ? parseNum(f.packPrice) : null;
  const costIn = parseNum(f.cost) ?? 0;
  const cost = f.costPer === "pack" && packSize ? r2(costIn / packSize) : costIn;
  // Gros uniquement : le prix de détail de référence est déduit du prix de gros.
  const price = f.saleMode === "wholesale" ? (packSize && packPrice != null ? r2(packPrice / packSize) : 0) : (parseNum(f.price) ?? 0);
  const stock = r3((wholesale && packSize ? (parseNum(f.stockPacks) ?? 0) * packSize : 0) + (parseNum(f.stockUnits) ?? 0));
  return {
    name: f.name.trim(), category: f.category, unit: f.unit.trim() || "pièce", price, cost,
    taxRate: f.taxRate.trim() === "" ? null : parseNum(f.taxRate),
    stock, minStock: parseNum(f.minStock) ?? 0, barcode: f.barcode.trim() || null, expiryDate: f.expiryDate || null,
    saleMode: f.saleMode, packUnit: wholesale ? f.packUnit.trim() || null : null, packSize, packPrice,
  };
}

function Section({ title, subtitle, children, step }: { title: string; subtitle?: string; children: ReactNode; step: number }) {
  return (
    <Card className="p-4 sm:p-6">
      <div className="flex items-start gap-3 mb-4 sm:mb-5">
        <span className="w-7 h-7 rounded-full bg-slate-900 text-white text-xs font-bold flex items-center justify-center flex-shrink-0">{step}</span>
        <div className="min-w-0">
          <h2 className="font-bold text-slate-900 leading-tight">{title}</h2>
          {subtitle && <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>}
        </div>
      </div>
      {children}
    </Card>
  );
}

/** Champ numérique : clavier numérique sur mobile, aucune valeur par défaut. */
function NumInput({ value, onChange, placeholder, suffix, autoFocus, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; suffix?: string; autoFocus?: boolean; ariaLabel?: string }) {
  return (
    <div className="relative">
      <input type="text" inputMode="decimal" autoComplete="off" autoFocus={autoFocus} aria-label={ariaLabel}
        className={inputClass + (suffix ? " pr-16" : "")} placeholder={placeholder} value={value}
        onChange={e => onChange(e.target.value.replace(/[^\d.,\s]/g, ""))} />
      {suffix && <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-slate-400 pointer-events-none max-w-[3.5rem] truncate">{suffix}</span>}
    </div>
  );
}

export default function ProductForm({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { products, categories, addCategory, requestOrExec, shopSettings } = useStore();
  const { push } = useToast();
  const editing = !!product;
  const initial = useMemo(() => (product ? fromProduct(product) : emptyForm({ category: categories[0] ?? "" })), [product]); // eslint-disable-line react-hooks/exhaustive-deps
  const [f, setF] = useState<FormState>(initial);
  const [busy, setBusy] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [newCat, setNewCat] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const nameRef = useRef<HTMLInputElement>(null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF(s => ({ ...s, [k]: v }));

  const wholesale = f.saleMode !== "retail";
  const retail = f.saleMode !== "wholesale";
  const unit = f.unit.trim() || "unité";
  const packName = f.packUnit.trim() || "conditionnement";
  const p = toPayload(f);
  const rate = p.taxRate ?? shopSettings.taxRate;
  const ht = (ttc: number) => ttc / (1 + rate / 100);
  const unitMargin = retail ? ht(p.price) - p.cost : null;
  const packMargin = wholesale && p.packSize && p.packPrice != null ? ht(p.packPrice) - p.cost * p.packSize : null;
  const packUnitPrice = wholesale && p.packSize && p.packPrice != null ? p.packPrice / p.packSize : null;
  const wholesaleSaving = f.saleMode === "both" && packUnitPrice != null && p.price > 0 ? (1 - packUnitPrice / p.price) * 100 : null;

  // ───────── Validation côté interface (le serveur revérifie tout) ─────────
  const problems: string[] = [];
  if (!p.name) problems.push("le nom du produit");
  if (!p.category) problems.push("la catégorie");
  if (retail && parseNum(f.price) == null) problems.push("le prix de vente au détail");
  if (wholesale) {
    if (!p.packUnit) problems.push("le conditionnement de gros");
    if (!(p.packSize && p.packSize > 0)) problems.push(`le nombre de ${unit} par ${packName}`);
    if (!(p.packPrice != null && p.packPrice > 0)) problems.push(`le prix de vente en gros du ${packName}`);
  }
  const badNumbers = [f.price, f.cost, f.taxRate, f.packSize, f.packPrice, f.stockPacks, f.stockUnits, f.minStock]
    .some(v => v.trim() !== "" && (parseNum(v) == null || (parseNum(v) as number) < 0));
  if (p.taxRate != null && p.taxRate > 100) problems.push("une TVA entre 0 et 100 %");

  const generateBarcode = async () => {
    setGenBusy(true);
    try { const r = await api<{ barcode: string }>("GET", "/products/next-barcode"); set("barcode", r.barcode); }
    catch (e) { push(errMsg(e), "error"); }
    setGenBusy(false);
  };

  const onScanned = (code: string) => {
    const clash = products.find(x => x.barcode === code && x.id !== product?.id);
    if (clash) { push(`Ce code est déjà utilisé par « ${clash.name} »`, "error"); return false; }
    set("barcode", code); setScanOpen(false); push("Code-barres lu");
    return true;
  };

  const createCategory = async () => {
    const name = (newCat ?? "").trim();
    if (!name) return push("Saisissez le nom de la catégorie", "error");
    const existing = categories.find(c => c.toLowerCase() === name.toLowerCase());
    if (existing) { set("category", existing); setNewCat(null); return; }
    if (!(await addCategory(name))) return;
    set("category", name); setNewCat(null);
    push(`Catégorie « ${name} » ajoutée`);
  };

  const save = async () => {
    if (busy) return;
    if (problems.length) return push(`Renseignez ${problems.join(", ")}.`, "error");
    if (badNumbers) return push("Un montant ou une quantité n'est pas un nombre valide.", "error");
    const clash = p.barcode && products.find(x => x.barcode === p.barcode && x.id !== product?.id);
    if (clash) return push(`Ce code-barres est déjà utilisé par « ${clash.name} »`, "error");
    setBusy(true);
    try {
      if (editing && product) {
        // N'envoie que les champs réellement modifiés : un stock changé entre-temps par une vente n'est pas écrasé.
        const before = toPayload(fromProduct(product)) as Record<string, unknown>;
        const after = p as Record<string, unknown>;
        const data: Record<string, unknown> = {};
        for (const k of Object.keys(after)) if (String(before[k] ?? "") !== String(after[k] ?? "")) data[k] = after[k];
        if (Object.keys(data).length === 0) { push("Aucune modification", "info"); onClose(); return; }
        const ok = await requestOrExec({
          kind: "product.update", module: "Produits", action: "Modifier un produit",
          description: `Modification de « ${p.name} »`, details: { produit: p.name, catégorie: p.category },
          payload: { id: product.id, data },
        });
        if (ok === "error") return;
        push(ok === "done" ? "Produit modifié avec succès" : "Modification envoyée pour validation");
        onClose();
      } else {
        const priceLabel = f.saleMode === "wholesale" ? `${fmtCurrency(p.packPrice ?? 0)} / ${packName}` : fmtCurrency(p.price);
        const ok = await requestOrExec({
          kind: "product.add", module: "Produits", action: "Ajouter un produit",
          description: `Ajout de « ${p.name} » — ${priceLabel}`,
          details: { produit: p.name, catégorie: p.category, prix: priceLabel, vente: SALE_MODES.find(m => m.value === f.saleMode)?.label ?? "" },
          payload: p,
        });
        if (ok === "error") return;
        push(ok === "done" ? `« ${p.name} » ajouté — saisissez le produit suivant` : `« ${p.name} » envoyé pour validation`);
        setAdded(a => [p.name, ...a].slice(0, 20));
        // Le formulaire reste ouvert : on garde catégorie, unité et mode de vente pour enchaîner les saisies.
        setF(s => emptyForm({ category: s.category, unit: s.unit, saleMode: s.saleMode, packUnit: s.packUnit, costPer: s.costPer, taxRate: s.taxRate }));
        window.scrollTo({ top: 0, behavior: "smooth" });
        setTimeout(() => nameRef.current?.focus(), 50);
      }
    } finally { setBusy(false); }
  };

  const fmtPct = (n: number) => `${Math.round(n * 10) / 10} %`.replace(".", ",");
  const marginRow = (label: string, m: number | null, base: number) => m == null ? null : (
    <div className="flex justify-between gap-3 text-sm">
      <span className="text-slate-600">{label}</span>
      <span className={`font-bold ${m < 0 ? "text-rose-600" : "text-emerald-700"}`}>{fmtCurrency(r2(m))}{base > 0 && <span className="font-normal text-slate-500"> ({fmtPct((m / base) * 100)})</span>}</span>
    </div>
  );

  return (
    <div className="space-y-4 sm:space-y-6 pb-24 lg:pb-0">
      {/* En-tête */}
      <div className="flex items-start gap-3">
        <button onClick={onClose} className="p-2 -ml-1 rounded-xl hover:bg-white border border-transparent hover:border-slate-200 transition flex-shrink-0" aria-label="Retour à la liste des produits" title="Retour aux produits">
          <IconArrowLeft size={20} />
        </button>
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900 leading-tight break-words">{editing ? `Modifier « ${product?.name} »` : "Ajouter produit"}</h1>
          <p className="text-slate-500 text-xs sm:text-sm mt-1">{editing ? "Modifiez les informations puis enregistrez." : "Le formulaire reste ouvert après chaque enregistrement pour enchaîner les saisies."}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6 items-start">
        <div className="lg:col-span-2 space-y-4 sm:space-y-6 min-w-0">
          {/* 1. Informations */}
          <Section step={1} title="Informations du produit">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <Field label="Nom du produit *">
                  <input ref={nameRef} autoFocus={!editing} className={inputClass} value={f.name} onChange={e => set("name", e.target.value)} placeholder="Ex : Riz Basmati 5 kg" />
                </Field>
              </div>
              <div>
                <span className="text-xs font-semibold text-slate-700 uppercase tracking-wide">Catégorie *</span>
                {newCat === null ? (
                  <div className="mt-1 flex gap-2">
                    <SearchSelect value={f.category} onChange={v => set("category", v)} className="flex-1 min-w-0"
                      placeholder={categories.length ? "Choisir une catégorie" : "Aucune catégorie"} options={categories.map(c => ({ value: c, label: c }))} />
                    <Button type="button" variant="outline" onClick={() => setNewCat("")} title="Ajouter catégorie" aria-label="Ajouter catégorie" className="!px-3 flex-shrink-0"><IconPlus size={16} /></Button>
                  </div>
                ) : (
                  <div className="mt-1 flex gap-2">
                    <input autoFocus className={inputClass + " min-w-0"} placeholder="Nouvelle catégorie" value={newCat}
                      onChange={e => setNewCat(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void createCategory(); } if (e.key === "Escape") setNewCat(null); }} />
                    <Button type="button" onClick={createCategory} className="!px-3 flex-shrink-0" aria-label="Valider la catégorie"><IconCheck size={16} /></Button>
                    <Button type="button" variant="ghost" onClick={() => setNewCat(null)} className="!px-3 flex-shrink-0" aria-label="Annuler">✕</Button>
                  </div>
                )}
              </div>
              <Field label="Unité de détail" hint="Unité dans laquelle le stock est compté.">
                <input className={inputClass} list="unit-suggestions" value={f.unit} onChange={e => set("unit", e.target.value)} placeholder="pièce, kg, bouteille…" />
                <datalist id="unit-suggestions">{UNIT_SUGGESTIONS.map(u => <option key={u} value={u} />)}</datalist>
              </Field>
              <div className="sm:col-span-2">
                <Field label="Code-barres" hint="Scannez avec la douchette (cliquez dans le champ), la caméra, ou générez un code interne.">
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input className={inputClass + " font-mono min-w-0 sm:flex-1"} value={f.barcode} onChange={e => set("barcode", e.target.value.trim())} placeholder="Scanner ou saisir…" />
                    <div className="grid grid-cols-2 sm:flex gap-2">
                      <Button type="button" variant="outline" onClick={() => setScanOpen(true)} title="Lire avec la caméra" aria-label="Lire avec la caméra" className="sm:!px-3"><IconCamera size={16} /> <span className="sm:hidden">Caméra</span></Button>
                      <Button type="button" variant="outline" onClick={generateBarcode} disabled={genBusy}>Générer</Button>
                    </div>
                  </div>
                </Field>
                {f.barcode && <div className="mt-2 overflow-x-auto"><BarcodeSvg code={f.barcode} height={44} /></div>}
              </div>
            </div>
          </Section>

          {/* 2. Mode de vente */}
          <Section step={2} title="Mode de vente" subtitle="Comment ce produit est-il vendu en caisse ?">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="Mode de vente">
              {SALE_MODES.map(m => {
                const on = f.saleMode === m.value;
                return (
                  <button key={m.value} type="button" role="radio" aria-checked={on} onClick={() => set("saleMode", m.value)}
                    className={`text-left p-3 rounded-xl border-2 transition ${on ? "border-slate-900 bg-slate-900 text-white" : "border-slate-200 hover:border-slate-400 bg-white"}`}>
                    <div className="flex items-center gap-2">
                      <span className={`w-4 h-4 rounded-full border-2 flex-shrink-0 ${on ? "border-white bg-white shadow-[inset_0_0_0_3px_#0f172a]" : "border-slate-300"}`} />
                      <span className="font-bold text-sm">{m.label}</span>
                    </div>
                    <div className={`text-xs mt-1 ${on ? "text-slate-300" : "text-slate-500"}`}>{m.hint}</div>
                  </button>
                );
              })}
            </div>

            {wholesale && (
              <div className="mt-4 p-3 sm:p-4 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field label="Conditionnement de gros *">
                  <input className={inputClass} list="pack-suggestions" value={f.packUnit} onChange={e => set("packUnit", e.target.value)} placeholder="carton, sac, casier…" />
                  <datalist id="pack-suggestions">{PACK_SUGGESTIONS.map(u => <option key={u} value={u} />)}</datalist>
                </Field>
                <Field label={`Nombre de ${unit} par ${packName} *`}>
                  <NumInput value={f.packSize} onChange={v => set("packSize", v)} placeholder="Ex : 12" suffix={unit} />
                </Field>
                <p className="sm:col-span-2 text-xs text-slate-500 -mt-1">Exemple : un carton de 12 bouteilles. Le stock reste compté en {unit} ; vendre 1 {packName} retire {p.packSize || "N"} {unit} du stock.</p>
              </div>
            )}
          </Section>

          {/* 3. Prix */}
          <Section step={3} title="Prix et coût" subtitle="Prix de vente TTC (TVA incluse) ; coût d'achat hors taxes.">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {retail && (
                <Field label={`Prix de vente au détail * (par ${unit})`}>
                  <NumInput value={f.price} onChange={v => set("price", v)} placeholder="Ex : 500" suffix={shopSettings.currency} />
                </Field>
              )}
              {wholesale && (
                <Field label={`Prix de vente en gros * (par ${packName})`} hint={packUnitPrice != null ? `Soit ${fmtCurrency(r2(packUnitPrice))} par ${unit}${wholesaleSaving != null ? ` (${wholesaleSaving >= 0 ? "-" : "+"}${fmtPct(Math.abs(wholesaleSaving))} par rapport au détail)` : ""}.` : undefined}>
                  <NumInput value={f.packPrice} onChange={v => set("packPrice", v)} placeholder="Ex : 5 400" suffix={shopSettings.currency} />
                </Field>
              )}
              <Field label="Coût d'achat HT" hint={f.costPer === "pack" && p.packSize ? `Soit ${fmtCurrency(p.cost)} par ${unit}.` : "Laissez vide si inconnu."}>
                <div className="flex flex-col min-[420px]:flex-row gap-2">
                  <div className="flex-1 min-w-0"><NumInput value={f.cost} onChange={v => set("cost", v)} placeholder="Ex : 400" suffix={shopSettings.currency} /></div>
                  {wholesale && (
                    <select aria-label="Coût saisi par" className={inputClass + " min-[420px]:!w-auto flex-shrink-0"} value={f.costPer} onChange={e => set("costPer", e.target.value as "unit" | "pack")}>
                      <option value="unit">par {unit}</option>
                      <option value="pack">par {packName}</option>
                    </select>
                  )}
                </div>
              </Field>
              <Field label="TVA du produit (%)" hint={`Vide = taux de la boutique (${shopSettings.taxRate} %). 0 = exonéré.`}>
                <NumInput value={f.taxRate} onChange={v => set("taxRate", v)} placeholder="Taux de la boutique" suffix="%" />
              </Field>
            </div>
            {(unitMargin != null || packMargin != null) && (parseNum(f.cost) != null) && (
              <div className="mt-4 p-3 rounded-xl bg-slate-50 space-y-1.5">
                {marginRow(`Marge par ${unit} (HT)`, unitMargin, ht(p.price))}
                {marginRow(`Marge par ${packName} (HT)`, packMargin, p.packPrice != null ? ht(p.packPrice) : 0)}
              </div>
            )}
          </Section>

          {/* 4. Stock */}
          <Section step={4} title="Stock et péremption" subtitle={editing ? "Modifier le stock ici crée une correction dans le journal des mouvements." : "Stock présent en magasin au moment de la création."}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {wholesale ? (
                <div className="sm:col-span-2">
                  <span className="text-xs font-semibold text-slate-700 uppercase tracking-wide">{editing ? "Stock actuel" : "Stock initial"}</span>
                  <div className="mt-1 grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] gap-2 items-center">
                    <NumInput value={f.stockPacks} onChange={v => set("stockPacks", v)} placeholder={`Nombre de ${packName}s`} suffix={f.packUnit.trim() || "colis"} ariaLabel={`Stock en ${packName}`} />
                    <span className="text-center text-slate-400 font-bold">+</span>
                    <NumInput value={f.stockUnits} onChange={v => set("stockUnits", v)} placeholder={`${unit} en plus`} suffix={unit} ariaLabel={`Stock en ${unit}`} />
                  </div>
                  <p className="text-xs text-slate-500 mt-1">Total : <b>{String(p.stock).replace(".", ",")} {unit}</b></p>
                </div>
              ) : (
                <Field label={editing ? "Stock actuel" : "Stock initial"}>
                  <NumInput value={f.stockUnits} onChange={v => set("stockUnits", v)} placeholder="Ex : 24" suffix={unit} />
                </Field>
              )}
              <Field label="Stock minimum (alerte)" hint={wholesale && p.packSize && p.minStock ? `Soit ${String(r2(p.minStock / p.packSize)).replace(".", ",")} ${packName}.` : "Une alerte est envoyée en dessous de ce seuil."}>
                <NumInput value={f.minStock} onChange={v => set("minStock", v)} placeholder="Ex : 5" suffix={unit} />
              </Field>
              <Field label="Date de péremption" hint="Facultatif.">
                <input type="date" lang="fr-FR" className={inputClass} value={f.expiryDate} onChange={e => set("expiryDate", e.target.value)} />
              </Field>
            </div>
          </Section>
        </div>

        {/* Colonne de droite : aperçu et actions */}
        <div className="space-y-4 lg:sticky lg:top-24">
          <Card className="p-4 sm:p-5">
            <div className="text-[11px] uppercase tracking-wide font-semibold text-slate-500">Aperçu en caisse</div>
            <div className="font-black text-slate-900 text-lg mt-1 break-words">{p.name || "Nom du produit"}</div>
            <div className="text-xs text-slate-500">{p.category || "Sans catégorie"} · {SALE_MODES.find(m => m.value === f.saleMode)?.label}</div>
            <div className="mt-3 space-y-1.5 text-sm">
              {retail && <div className="flex justify-between gap-2"><span className="text-slate-600">1 {unit}</span><b>{f.price.trim() ? fmtCurrency(p.price) : "—"}</b></div>}
              {wholesale && <div className="flex justify-between gap-2"><span className="text-slate-600">1 {packName}{p.packSize ? ` (${p.packSize} ${unit})` : ""}</span><b>{p.packPrice != null ? fmtCurrency(p.packPrice) : "—"}</b></div>}
              <div className="flex justify-between gap-2 pt-1.5 border-t border-slate-100"><span className="text-slate-600">Stock</span><b>{p.stock ? `${String(p.stock).replace(".", ",")} ${unit}` : "—"}</b></div>
            </div>
            {problems.length > 0 && <p className="mt-3 text-xs text-amber-700 bg-amber-50 rounded-lg p-2">À renseigner : {problems.join(", ")}.</p>}
            <div className="hidden lg:grid gap-2 mt-4">
              <Button onClick={save} disabled={busy}>{editing ? "Enregistrer les modifications" : "Créer le produit"}</Button>
              <Button variant="ghost" onClick={onClose}>{editing ? "Annuler" : "Terminer"}</Button>
            </div>
          </Card>

          {added.length > 0 && (
            <Card className="p-4">
              <div className="text-xs font-bold uppercase text-slate-500 mb-2">Ajoutés pendant cette saisie ({added.length})</div>
              <ul className="space-y-1 text-sm max-h-48 overflow-y-auto">
                {added.map((n, i) => <li key={i} className="flex items-center gap-2 text-slate-700"><IconCheck size={14} className="text-emerald-600 flex-shrink-0" /><span className="truncate">{n}</span></li>)}
              </ul>
            </Card>
          )}
        </div>
      </div>

      {/* Barre d'actions fixe sur téléphone / tablette */}
      <div className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-slate-200 p-3 flex gap-2" style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}>
        <Button variant="ghost" onClick={onClose} className="flex-1">{editing ? "Annuler" : "Terminer"}</Button>
        <Button onClick={save} disabled={busy} className="flex-[2]">{editing ? "Enregistrer" : "Créer le produit"}</Button>
      </div>

      <CameraScanner open={scanOpen} onClose={() => setScanOpen(false)} onDetect={onScanned} />
    </div>
  );
}
