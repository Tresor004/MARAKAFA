import { useState, useMemo, useRef, useCallback, useEffect } from "react";
import { useStore, fmtCurrency, fmtDate } from "../store";
import { Sale, Product, Customer } from "../types";
import { Card, Button, Modal, inputClass, Badge, EmptyState, SearchSelect, useToast } from "../components/ui";
import { IconPlus, IconTrash, IconSearch, IconPrinter, IconMinus, IconClose, IconCamera, IconTag } from "../components/Icons";
import { priceLine } from "../utils/pricing";
import { sellsRetail, sellsWholesale, saleItemQtyLabel, todayIso } from "../utils/packs";
import { useScanner, CameraScanner } from "../components/scan";
import InvoicePrint from "../components/InvoicePrint";
import ReturnModal from "../components/ReturnModal";
import SettleModal from "../components/SettleModal";
import { OpenCashModal, CloseCashModal } from "../components/CashModals";
import { PAYMENT_METHODS } from "../constants";

/**
 * Ligne du panier : seuls produit, unité de vente, quantité et remise manuelle partent au serveur (qui recalcule tous les montants).
 * unit = "pack" : vente en gros, la quantité compte des conditionnements (carton, sac…).
 */
interface Line { productId: string; unit: "unit" | "pack"; quantity: number; discountPercent: number }
const lineKey = (l: { productId: string; unit: "unit" | "pack" }) => `${l.productId}|${l.unit}`;

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const addDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const plural = (word: string, n: number) => (n > 1 && !/[sx]$/.test(word) ? `${word}s` : word);

function PaymentBadge({ sale }: { sale: Sale }) {
  const st = sale.paymentStatus ?? "paid";
  if (st === "paid") return null;
  return <Badge tone={st === "unpaid" ? "rose" : "amber"}>{st === "unpaid" ? "Impayé" : "Partiel"}</Badge>;
}

export default function Sales({ initialTab = "pos" }: { initialTab?: "pos" | "history" }) {
  const { products, sales, customers, promotions, cashSession, currentUser, addSale, shopSettings: ss, isAdmin, canAccess } = useStore();
  const { push } = useToast();
  const [tab, setTab] = useState<"pos" | "history">(initialTab);
  const [cart, setCart] = useState<Line[]>([]);
  const [rawInputs, setRawInputs] = useState<Record<string, string>>({});
  const [search, setSearch] = useState("");
  const [customerId, setCustomerId] = useState<string | undefined>();
  const [paymentMethod, setPaymentMethod] = useState("Espèces");
  /** Montant remis par le client : obligatoire. Inférieur au total = paiement partiel / à crédit. */
  const [paidInput, setPaidInput] = useState("");
  /** Date limite de paiement du crédit (proposée selon le délai réglé dans les paramètres). */
  const [dueDate, setDueDate] = useState("");
  const [lastSale, setLastSale] = useState<Sale | null>(null);
  const [flashedProduct, setFlashedProduct] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [openCash, setOpenCash] = useState(false);
  const [closeCash, setCloseCash] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const cartRef = useRef<HTMLDivElement>(null);

  // History
  const [histSearch, setHistSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "unpaid" | "returns">("all");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [returnSale, setReturnSale] = useState<Sale | null>(null);
  const [settleFor, setSettleFor] = useState<{ customer: Customer; saleId?: string } | null>(null);
  const detailSale = useMemo(() => sales.find(s => s.id === detailId) ?? null, [sales, detailId]);

  const productById = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const maxManualDiscount = isAdmin ? 100 : ss.maxDiscountPercent;

  const filteredProducts = useMemo(() => {
    const q = search.toLowerCase().trim();
    return products.filter(p => !q || p.name.toLowerCase().includes(q) || (p.barcode || "").includes(q));
  }, [products, search]);

  // ───────── Aperçu des prix (le serveur recalcule à l'enregistrement) ─────────
  const priced = useMemo(() => cart.map(l => {
    const p = productById.get(l.productId);
    if (!p) return null;
    const isPack = l.unit === "pack";
    const units = isPack ? l.quantity * (p.packSize ?? 1) : l.quantity;
    return { line: l, product: p, units, ...priceLine(p, units, l.discountPercent, promotions, ss.taxRate, isPack ? l.quantity : null) };
  }).filter((x): x is NonNullable<typeof x> => !!x), [cart, productById, promotions, ss.taxRate]);

  /** Unités de détail déjà dans le panier pour un produit (lignes détail + gros), hors ligne `exceptKey`. */
  const unitsInCart = useCallback((productId: string, exceptKey?: string) => cart.reduce((a, l) => {
    if (l.productId !== productId || lineKey(l) === exceptKey) return a;
    const p = productById.get(productId);
    return a + (l.unit === "pack" ? l.quantity * (p?.packSize ?? 1) : l.quantity);
  }, 0), [cart, productById]);

  const listTotal = r2(priced.reduce((a, x) => a + x.list, 0));
  const total = r2(priced.reduce((a, x) => a + x.total, 0));
  const discounts = r2(listTotal - total);
  const vat = r2(priced.reduce((a, x) => a + x.taxAmount, 0));

  const paidNum = paidInput.trim() === "" ? null : Number(paidInput.replace(/\s/g, "").replace(",", "."));
  const paidMissing = paidNum === null;
  const paidValid = paidNum !== null && Number.isFinite(paidNum) && paidNum >= 0;
  const change = paidNum !== null && paidValid ? Math.max(0, r2(paidNum - total)) : 0;
  const creditDue = paidNum !== null && paidValid ? Math.max(0, r2(total - paidNum)) : 0;
  const customer = customers.find(c => c.id === customerId);
  const creditProblem =
    creditDue <= 0.004 ? "" :
    !ss.allowCredit ? "Le paiement partiel / à crédit est désactivé dans les paramètres." :
    !customer ? "Choisissez un client pour vendre à crédit." :
    customer.creditLimit != null && (customer.balance ?? 0) + creditDue > customer.creditLimit + 0.004
      ? `Plafond de crédit dépassé (plafond ${fmtCurrency(customer.creditLimit)}, déjà dû ${fmtCurrency(customer.balance ?? 0)}).`
    : !dueDate ? "Fixez la date limite de paiement du crédit."
    : dueDate < addDays(0) ? "La date limite de paiement ne peut pas être passée." : "";
  const defaultDue = addDays(Math.max(1, ss.creditDefaultDays || 30));
  const sessionBlocked = !cashSession; // caisse fermée = aucune vente possible

  // Crédit : propose la date limite par défaut dès qu'un reste à payer apparaît
  const hasCredit = creditDue > 0.004;
  useEffect(() => { if (hasCredit && !dueDate) setDueDate(defaultDue); }, [hasCredit]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Ajoute 1 unité (détail) ou 1 conditionnement (gros) ; par défaut au détail si le produit s'y vend. */
  const addToCart = useCallback((p: Product, unit?: "unit" | "pack") => {
    const u: "unit" | "pack" = unit ?? (sellsRetail(p) ? "unit" : "pack");
    if (u === "pack" && !sellsWholesale(p)) return push(`« ${p.name} » n'est pas vendu en gros`, "error");
    if (u === "unit" && !sellsRetail(p)) return push(`« ${p.name} » est vendu uniquement par ${p.packUnit}`, "error");
    const step = u === "pack" ? (p.packSize ?? 1) : 1;
    if (unitsInCart(p.id) + step > p.stock + 1e-9) return push("Stock insuffisant", "error");
    setCart(c => {
      const key = lineKey({ productId: p.id, unit: u });
      const existing = c.find(i => lineKey(i) === key);
      if (existing) return c.map(i => lineKey(i) === key ? { ...i, quantity: +(i.quantity + 1).toFixed(3) } : i);
      return [...c, { productId: p.id, unit: u, quantity: 1, discountPercent: 0 }];
    });
    setFlashedProduct(p.id);
    setTimeout(() => setFlashedProduct(null), 600);
  }, [push, unitsInCart]);

  /** Code lu par une douchette ou la caméra → ajoute le produit correspondant. */
  const handleScan = useCallback((raw: string) => {
    const code = raw.trim();
    const p = products.find(x => x.barcode === code);
    if (!p) { push(`Code inconnu : ${code}`, "error"); return false; }
    addToCart(p);
    push(`${p.name} ajouté`);
    return true;
  }, [products, addToCart, push]);

  useScanner(handleScan, tab === "pos" && !cameraOpen && !openCash && !closeCash);

  const onSearchKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const code = search.trim();
    if (!code) return;
    const exact = products.find(p => p.barcode === code);
    if (exact) { addToCart(exact); setSearch(""); return; }
    if (filteredProducts.length === 1) { addToCart(filteredProducts[0]); setSearch(""); return; }
    push(filteredProducts.length === 0 ? `Aucun produit pour « ${code} »` : "Plusieurs produits correspondent : précisez ou cliquez sur l'un d'eux", "error");
  };

  const updateLine = (key: string, patch: Partial<Line>) =>
    setCart(c => c.map(i => lineKey(i) === key ? { ...i, ...patch } : i));

  /** Quantité maximale d'une ligne (dans son unité) compte tenu du stock et des autres lignes du même produit. */
  const maxQty = (l: Line) => {
    const p = productById.get(l.productId);
    if (!p) return 999999;
    const left = p.stock - unitsInCart(l.productId, lineKey(l));
    return l.unit === "pack" ? Math.floor((left + 1e-9) / (p.packSize || 1)) : left;
  };

  const changeQty = (key: string, delta: number) => {
    setCart(c => c.flatMap(i => {
      if (lineKey(i) !== key) return [i];
      const newQty = +Math.min(i.quantity + delta, maxQty(i)).toFixed(3);
      if (delta > 0 && newQty <= i.quantity) { push("Stock insuffisant", "error"); return [i]; }
      if (newQty <= 0) return [];
      return [{ ...i, quantity: newQty }];
    }));
  };

  const setItemQty = (l: Line, raw: string) => {
    const num = parseFloat(raw.replace(",", "."));
    if (isNaN(num)) return;
    const q = l.unit === "pack" ? Math.floor(num) : num; // un conditionnement ne se fractionne pas
    updateLine(lineKey(l), { quantity: +Math.min(Math.max(0, q), maxQty(l)).toFixed(3) });
  };

  const removeItem = (key: string) => {
    setCart(c => c.filter(i => lineKey(i) !== key));
    setRawInputs(r => { const n = { ...r }; delete n[key]; return n; });
  };

  const clearCart = () => { setCart([]); setPaidInput(""); setDueDate(""); setRawInputs({}); };

  const [saving, setSaving] = useState(false);
  const confirmSale = async () => {
    if (saving) return; // évite le double encaissement sur double-clic
    const valid = cart.filter(i => i.quantity > 0 && !isNaN(i.quantity));
    if (valid.length === 0) return push("Le panier est vide", "error");
    if (paidMissing) return push("Saisissez le montant reçu du client (bouton « Exact » si le compte est juste)", "error");
    if (!paidValid) return push("Montant reçu invalide", "error");
    if (creditProblem) return push(creditProblem, "error");
    if (sessionBlocked) return push("Ouvrez la caisse avant de vendre", "error");
    setSaving(true);
    // Le serveur recalcule prix, promotions, TVA, totaux et n° de facture ; le stock est décrémenté de façon atomique.
    const sale = await addSale(valid.map(l => ({ productId: l.productId, unit: l.unit, quantity: l.quantity, discountPercent: l.discountPercent })),
      customerId, paymentMethod, paidNum ?? undefined, creditDue > 0.004 ? dueDate : undefined);
    setSaving(false);
    if (!sale) return; // refus du serveur (stock insuffisant, remise trop forte…) : le panier est conservé
    setLastSale(sale);
    setCart([]); setPaidInput(""); setDueDate(""); setRawInputs({});
    push(sale.balanceDue && sale.balanceDue > 0 ? `Vente enregistrée — ${fmtCurrency(sale.balanceDue)} à crédit` : "Vente enregistrée !");
    searchRef.current?.focus();
  };

  const printSale = (s: Sale) => { setLastSale(s); setTimeout(() => window.print(), 200); };

  // ───────────────────────── Barre de caisse ─────────────────────────
  const cashBar = canAccess("sales") && (
    <Card className={`p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-3 ${sessionBlocked ? "border-amber-300 bg-amber-50" : ""}`}>
      {cashSession ? (
        <>
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse flex-shrink-0" />
            <div className="min-w-0 text-sm">
              <div className="font-bold text-slate-900">Caisse ouverte <span className="font-normal text-slate-500">depuis {new Date(cashSession.openedAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span></div>
              <div className="text-xs text-slate-600 flex flex-wrap gap-x-4">
                {cashSession.previousDayAmount != null && <span>Veille : <b>{fmtCurrency(cashSession.previousDayAmount)}</b></span>}
                <span>À l'ouverture : <b>{fmtCurrency(cashSession.openingFloat)}</b></span>
                <span>Ventes : <b>{cashSession.summary.salesCount}</b> · {fmtCurrency(cashSession.summary.salesTotal)}</span>
                <span>Espèces attendues : <b>{fmtCurrency(cashSession.summary.expectedCash)}</b></span>
              </div>
            </div>
          </div>
          <Button variant="outline" onClick={() => setCloseCash(true)}>Fermer la caisse</Button>
        </>
      ) : (
        <>
          <div className="flex items-center gap-3 flex-1 min-w-0 text-sm">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-400 flex-shrink-0" />
            <div>
              <div className="font-bold text-slate-900">Caisse fermée</div>
              <div className="text-xs text-slate-600">Aucune vente n'est possible tant que la caisse n'est pas ouverte.</div>
            </div>
          </div>
          <Button onClick={() => setOpenCash(true)}>Ouvrir la caisse</Button>
        </>
      )}
    </Card>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-black text-slate-900">Caisse & Ventes</h1>
          <p className="text-slate-500 text-xs sm:text-sm mt-1">Caissier : <b>{currentUser?.name}</b> · {new Date().toLocaleDateString("fr-FR")}</p>
        </div>
        <div className="grid grid-cols-2 sm:inline-flex bg-white border border-slate-200 rounded-xl p-1 text-sm w-full sm:w-auto">
          <button onClick={() => setTab("pos")} className={`px-3 sm:px-4 py-2 sm:py-1.5 rounded-lg font-medium transition ${tab === "pos" ? "bg-slate-900 text-white" : "text-slate-700"}`}>Nouvelle vente</button>
          <button onClick={() => setTab("history")} className={`px-3 sm:px-4 py-2 sm:py-1.5 rounded-lg font-medium transition ${tab === "history" ? "bg-slate-900 text-white" : "text-slate-700"}`}>Historique ({sales.length})</button>
        </div>
      </div>

      {cashBar}

      {tab === "pos" && (
        <div className={`grid grid-cols-1 lg:grid-cols-5 gap-4 sm:gap-6 ${cart.length > 0 ? "pb-20 lg:pb-0" : ""}`}>
          <div className="lg:col-span-3 space-y-4 min-w-0">
            <Card className="p-3 sm:p-4">
              <div className="flex gap-2">
                <div className="relative flex-1 min-w-0">
                  <IconSearch size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input ref={searchRef} className={inputClass + " pl-9 pr-9"} aria-label="Rechercher ou scanner un produit"
                    placeholder="Rechercher ou scanner…" value={search}
                    onChange={e => setSearch(e.target.value)} onKeyDown={onSearchKey} />
                  {search && <button onClick={() => setSearch("")} aria-label="Effacer la recherche" className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"><IconClose size={14} /></button>}
                </div>
                <Button variant="outline" onClick={() => setCameraOpen(true)} title="Scanner avec la caméra" aria-label="Scanner avec la caméra" className="flex-shrink-0 !px-3 sm:!px-4"><IconCamera size={16} /> <span className="hidden sm:inline">Caméra</span></Button>
              </div>
              <p className="hidden sm:block text-[11px] text-slate-400 mt-2">Douchette : scannez directement, le produit est ajouté au panier. Entrée valide un code exact.</p>
            </Card>

            <Card className="p-3 sm:p-4">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className="font-bold">Catalogue ({filteredProducts.length})</h3>
                <span className="text-xs text-slate-500 text-right">Touchez un produit pour l'ajouter</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-2 sm:gap-3 lg:max-h-[560px] lg:overflow-y-auto lg:pr-1">
                {filteredProducts.map(p => {
                  const retail = sellsRetail(p), wholesale = sellsWholesale(p);
                  const promo = retail ? priceLine(p, 1, 0, promotions, ss.taxRate).promotion : null;
                  const promoPrice = promo ? priceLine(p, Math.max(1, promo.minQuantity), 0, promotions, ss.taxRate).total / Math.max(1, promo.minQuantity) : p.price;
                  const left = p.stock - unitsInCart(p.id);
                  const out = p.stock <= 0;
                  return (
                    <div key={p.id}
                      className={`relative flex flex-col rounded-xl border transition overflow-hidden ${out ? "opacity-50" : ""} ${
                        flashedProduct === p.id ? "border-emerald-500 bg-emerald-50 ring-2 ring-emerald-500/30" : promo ? "border-emerald-300 bg-emerald-50/40" : "border-slate-200 bg-white"}`}>
                      <button type="button" onClick={() => addToCart(p)} disabled={out} aria-label={`Ajouter ${p.name}`}
                        className="flex-1 text-left p-2.5 sm:p-3 hover:bg-slate-50/80 active:bg-slate-100 disabled:cursor-not-allowed transition">
                        <div className="flex items-start justify-between gap-1.5 mb-1.5 min-h-[1.25rem]">
                          {promo ? (
                            <span className="inline-flex items-center gap-1 whitespace-nowrap bg-emerald-600 text-white text-[10px] font-bold uppercase px-1.5 py-0.5 rounded-md shadow-sm" title={promo.name}>
                              <IconTag size={10} /> {promo.type === "percent" ? `-${promo.value} %` : "Promo"}
                            </span>
                          ) : <span />}
                          <Badge tone={out ? "rose" : left <= p.minStock ? "amber" : "emerald"}>{String(Math.round(p.stock * 1000) / 1000).replace(".", ",")}</Badge>
                        </div>
                        <div className="font-semibold text-sm text-slate-900 line-clamp-2 leading-snug min-h-[2.5rem] break-words">{p.name}</div>
                        <div className="mt-1.5">
                          {retail && (
                            <div className="flex flex-wrap items-baseline gap-x-1.5">
                              {promo && <span className="text-xs text-slate-400 line-through">{fmtCurrency(p.price)}</span>}
                              <span className={`font-bold ${promo ? "text-emerald-700" : "text-slate-900"}`}>{fmtCurrency(promoPrice)}</span>
                              <span className="text-[10px] text-slate-400">/ {p.unit}</span>
                            </div>
                          )}
                          {!retail && wholesale && (
                            <div className="flex flex-wrap items-baseline gap-x-1.5"><span className="font-bold text-slate-900">{fmtCurrency(p.packPrice ?? 0)}</span><span className="text-[10px] text-slate-400">/ {p.packUnit} de {p.packSize}</span></div>
                          )}
                          {promo && promo.minQuantity > 1 && <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">dès {promo.minQuantity} unités</div>}
                        </div>
                      </button>
                      {retail && wholesale && (
                        <button type="button" onClick={() => addToCart(p, "pack")} disabled={out}
                          className="w-full flex items-center justify-between gap-1 border-t border-slate-200 bg-slate-50 hover:bg-slate-900 hover:text-white px-2.5 sm:px-3 py-1.5 text-[11px] font-semibold text-slate-700 transition disabled:cursor-not-allowed">
                          <span className="min-w-0 text-left leading-tight">+ 1 {p.packUnit} <span className="font-normal opacity-70">({p.packSize})</span></span><span className="flex-shrink-0 whitespace-nowrap">{fmtCurrency(p.packPrice ?? 0)}</span>
                        </button>
                      )}
                    </div>
                  );
                })}
                {filteredProducts.length === 0 && <div className="col-span-full text-center text-slate-500 py-8">Aucun produit</div>}
              </div>
            </Card>

            {lastSale && (
              <Card className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 text-sm">
                <div className="min-w-0">
                  <span className="text-slate-500">Dernière vente : </span><b className="font-mono">{lastSale.invoiceNo}</b>
                  <span className="text-slate-500"> · {fmtCurrency(lastSale.total)}</span>
                  {(lastSale.balanceDue ?? 0) > 0 && <span className="text-rose-600 font-semibold"> · reste {fmtCurrency(lastSale.balanceDue ?? 0)}</span>}
                </div>
                <Button variant="outline" onClick={() => printSale(lastSale)} className="flex-shrink-0"><IconPrinter size={14} /> Facture</Button>
              </Card>
            )}
          </div>

          <div className="lg:col-span-2 space-y-4 min-w-0" ref={cartRef}>
            <Card className="p-4 sm:p-5 lg:sticky lg:top-24">
              <div className="flex items-center justify-between mb-3">
                <h3 className="font-bold text-slate-900">Panier ({cart.length})</h3>
                {cart.length > 0 && <span className="text-xs text-slate-500">{fmtCurrency(total)}</span>}
              </div>
              <div className="space-y-2 lg:max-h-[340px] lg:overflow-y-auto lg:pr-1">
                {cart.length === 0 && <p className="text-slate-500 text-sm py-8 text-center">Votre panier est vide.</p>}
                {priced.map(({ line, product, units, total: lineTotal, promotion, discountAmount, list }) => {
                  const key = lineKey(line);
                  const isPack = line.unit === "pack";
                  const displayValue = rawInputs[key] ?? String(line.quantity);
                  const unitLabel = isPack ? plural(product.packUnit || "colis", line.quantity) : product.unit;
                  return (
                    <div key={key} className="p-3 rounded-xl bg-slate-50 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-semibold text-slate-900 leading-snug break-words">
                            {product.name}
                            {isPack && <span className="ml-1.5 align-middle inline-flex px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold uppercase">Gros</span>}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            {isPack ? <>{fmtCurrency(product.packPrice ?? 0)} × {line.quantity} {unitLabel} <span className="text-slate-400">({String(units).replace(".", ",")} {product.unit})</span></>
                              : <>{fmtCurrency(product.price)} × {String(line.quantity).replace(".", ",")} {product.unit}</>}
                          </div>
                          {promotion && <div className="text-[11px] text-emerald-700 font-semibold mt-0.5">🏷 {promotion.name}</div>}
                        </div>
                        <div className="text-right flex-shrink-0">
                          {discountAmount > 0 && <div className="text-[11px] text-slate-400 line-through">{fmtCurrency(list)}</div>}
                          <div className="text-sm font-bold text-slate-900">{fmtCurrency(lineTotal)}</div>
                          <button onClick={() => removeItem(key)} className="text-rose-600 text-[11px] hover:underline py-1">Retirer</button>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <div className="flex items-center gap-1.5 flex-1 min-w-[9rem]">
                          <button onClick={() => { setRawInputs(r => { const n = { ...r }; delete n[key]; return n; }); changeQty(key, -1); }}
                            className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center hover:bg-slate-100 flex-shrink-0 active:scale-95 transition" title="-1" aria-label="Moins un"><IconMinus size={12} /></button>
                          <input type="text" inputMode={isPack ? "numeric" : "decimal"} value={displayValue} aria-label={`Quantité ${product.name}`}
                            onChange={e => { setRawInputs(r => ({ ...r, [key]: e.target.value })); setItemQty(line, e.target.value); }}
                            onBlur={() => { setRawInputs(r => { const n = { ...r }; delete n[key]; return n; }); if (!line.quantity || line.quantity <= 0) removeItem(key); }}
                            className="flex-1 min-w-0 h-9 text-center text-sm font-bold border border-slate-300 rounded-lg px-1 outline-none focus:border-slate-800 focus:ring-2 focus:ring-slate-800/10 transition" />
                          <button onClick={() => { setRawInputs(r => { const n = { ...r }; delete n[key]; return n; }); changeQty(key, 1); }}
                            className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center flex-shrink-0 active:scale-95 transition" title="+1" aria-label="Plus un"><IconPlus size={12} /></button>
                        </div>
                        <label className="flex items-center gap-1 text-[11px] text-slate-500 flex-shrink-0" title={`Remise manuelle (max ${maxManualDiscount} %)`}>
                          <span>Remise</span>
                          <input type="text" inputMode="decimal" aria-label={`Remise % ${product.name}`}
                            value={line.discountPercent || ""} placeholder="—"
                            onChange={e => updateLine(key, { discountPercent: Math.min(maxManualDiscount, Math.max(0, Number(e.target.value.replace(",", ".")) || 0)) })}
                            className="w-12 h-9 text-center text-sm border border-slate-300 rounded-lg px-1 outline-none focus:border-slate-800" />
                          <span>%</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="border-t border-slate-200 mt-4 pt-4 space-y-3 text-sm">
                <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2"><span className="text-slate-600">Client</span>
                  <SearchSelect value={customerId || ""} onChange={v => setCustomerId(v || undefined)} className="min-w-0"
                    options={customers.map(c => ({ value: c.id, label: c.name + ((c.balance ?? 0) > 0 ? ` (doit ${fmtCurrency(c.balance ?? 0)})` : "") }))}
                    allLabel="Client de passage" placeholder="Client de passage" />
                </div>
                {customer && (customer.balance ?? 0) > 0 && (
                  <div className="text-[11px] text-rose-600 text-right -mt-1">
                    Ce client doit déjà {fmtCurrency(customer.balance ?? 0)}{customer.creditLimit != null && ` · plafond ${fmtCurrency(customer.creditLimit)}`}
                    {(customer.overdueAmount ?? 0) > 0 && <b> · {fmtCurrency(customer.overdueAmount ?? 0)} en retard</b>}
                  </div>
                )}
                <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-2"><span className="text-slate-600">Paiement</span>
                  <SearchSelect value={paymentMethod} onChange={setPaymentMethod} className="min-w-0"
                    options={PAYMENT_METHODS.map(m => ({ value: m, label: m }))} />
                </div>
                <div>
                  <label htmlFor="paid-input" className="block text-slate-600 mb-1">Montant reçu du client <span className="text-rose-600">*</span></label>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <input id="paid-input" type="text" inputMode="decimal" autoComplete="off" aria-required="true"
                        className={`flex-1 min-w-0 h-10 border rounded-lg px-3 text-sm text-right font-semibold outline-none focus:ring-2 focus:ring-slate-800/10 ${cart.length > 0 && paidMissing ? "border-amber-400 bg-amber-50/50 focus:border-amber-500" : "border-slate-300 focus:border-slate-800"}`}
                        placeholder="Saisir le montant" value={paidInput} onChange={e => setPaidInput(e.target.value.replace(/[^\d.,\s]/g, ""))} />
                      <button type="button" onClick={() => setPaidInput(String(total))} disabled={cart.length === 0} className="h-10 text-xs px-2.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold flex-shrink-0 disabled:opacity-50" title="Le client donne le montant exact">Exact</button>
                      {ss.allowCredit && <button type="button" onClick={() => setPaidInput("0")} disabled={cart.length === 0} className="h-10 text-xs px-2.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-800 font-semibold flex-shrink-0 disabled:opacity-50" title="Tout à crédit">Crédit</button>}
                    </div>
                    {cart.length > 0 && paidMissing && <p className="text-[11px] text-amber-700 mt-1">Obligatoire : saisissez ce que le client vous remet.</p>}
                  </div>
                </div>
                <div className="flex justify-between text-slate-600"><span>Monnaie à rendre</span><span className="font-bold text-slate-900">{fmtCurrency(change)}</span></div>
                {creditDue > 0.004 && (
                  <div className={`p-3 rounded-xl text-xs space-y-2 ${creditProblem ? "bg-rose-50 text-rose-700 border border-rose-200" : "bg-amber-50 text-amber-800 border border-amber-200"}`}>
                    <div className="flex justify-between font-bold text-sm"><span>Reste à crédit</span><span>{fmtCurrency(creditDue)}</span></div>
                    {customer && (
                      <label className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                        <span className="font-semibold">À payer avant le <span className="text-rose-600">*</span></span>
                        <input type="date" lang="fr-FR" min={addDays(0)} value={dueDate} onChange={e => setDueDate(e.target.value)}
                          className="h-9 border border-amber-300 bg-white rounded-lg px-2 text-xs text-slate-900 outline-none focus:border-amber-600" />
                      </label>
                    )}
                    {customer && <div className="flex flex-wrap gap-1">{[7, 15, 30].map(d => (
                      <button key={d} type="button" onClick={() => setDueDate(addDays(d))} className={`px-2 py-1 rounded-md font-semibold ${dueDate === addDays(d) ? "bg-amber-700 text-white" : "bg-white/70 hover:bg-white"}`}>{d} jours</button>
                    ))}</div>}
                    <div>{creditProblem || `Sera inscrit sur le compte de ${customer?.name}. Un rappel vous sera envoyé, puis une alerte si l'échéance est dépassée.`}</div>
                  </div>
                )}
                {discounts > 0.004 && (
                  <>
                    <div className="flex justify-between text-slate-500"><span>Sous-total catalogue</span><span>{fmtCurrency(listTotal)}</span></div>
                    <div className="flex justify-between text-emerald-700 font-semibold"><span>Remises & promotions</span><span>-{fmtCurrency(discounts)}</span></div>
                  </>
                )}
                {vat > 0.004 && <div className="flex justify-between text-slate-500 text-xs"><span>dont TVA incluse</span><span>{fmtCurrency(vat)}</span></div>}
                <div className="border-t pt-2 flex justify-between text-lg font-black"><span>Total</span><span>{fmtCurrency(total)}</span></div>
              </div>

              <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] sm:grid-cols-2 gap-2">
                <Button variant="ghost" onClick={clearCart} disabled={cart.length === 0} className="w-full"><IconTrash size={16} /> Vider</Button>
                <Button variant="success" onClick={confirmSale} disabled={cart.length === 0 || saving || paidMissing || !paidValid || !!creditProblem || sessionBlocked} className="w-full !py-2.5">Valider la vente</Button>
              </div>
              {sessionBlocked && <p className="text-[11px] text-amber-700 mt-2 text-center">Ouvrez la caisse pour pouvoir vendre.</p>}
              {!sessionBlocked && cart.length > 0 && paidMissing && <p className="text-[11px] text-slate-500 mt-2 text-center">Saisissez le montant reçu pour valider la vente.</p>}
            </Card>
          </div>
        </div>
      )}

      {/* Accès rapide au panier sur téléphone */}
      {tab === "pos" && cart.length > 0 && (
        <button type="button" onClick={() => cartRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          className="lg:hidden fixed bottom-4 inset-x-4 z-30 flex items-center justify-between gap-3 px-4 py-3 rounded-2xl bg-slate-900 text-white shadow-2xl shadow-slate-900/40 active:scale-[.98] transition"
          style={{ marginBottom: "env(safe-area-inset-bottom)" }}>
          <span className="flex items-center gap-2 font-semibold text-sm"><span className="w-6 h-6 rounded-full bg-white text-slate-900 text-xs font-black flex items-center justify-center">{cart.length}</span> Voir le panier</span>
          <span className="font-black">{fmtCurrency(total)}</span>
        </button>
      )}

      {tab === "history" && (() => {
        const q = histSearch.toLowerCase().trim();
        const filtered = sales.filter(s => {
          if (q && !s.invoiceNo.toLowerCase().includes(q) && !(s.customerName || "").toLowerCase().includes(q)) return false;
          if (dateFrom && s.date < dateFrom) return false;
          if (dateTo && s.date > dateTo) return false;
          if (statusFilter === "unpaid" && !((s.balanceDue ?? 0) > 0.004)) return false;
          if (statusFilter === "returns" && !((s.returnedTotal ?? 0) > 0)) return false;
          return true;
        });
        const hasFilters = !!(q || dateFrom || dateTo || statusFilter !== "all");
        const clearFilters = () => { setHistSearch(""); setDateFrom(""); setDateTo(""); setStatusFilter("all"); };
        const filteredTotal = filtered.reduce((a, b) => a + b.total - (b.returnedTotal ?? 0), 0);
        const filteredDue = filtered.reduce((a, b) => a + (b.balanceDue ?? 0), 0);

        return (
          <div className="space-y-4">
            <Card className="p-4">
              <div className="grid grid-cols-2 lg:grid-cols-[minmax(0,1fr)_10rem_10rem_12rem_auto] gap-2 items-center">
                <div className="relative col-span-2 lg:col-span-1 min-w-0">
                  <IconSearch size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input className={inputClass + " pl-9 pr-9"} placeholder="N° de facture ou client…" value={histSearch} onChange={e => setHistSearch(e.target.value)} />
                  {histSearch && <button onClick={() => setHistSearch("")} aria-label="Effacer" className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"><IconClose size={14} /></button>}
                </div>
                <label className="min-w-0"><span className="sr-only">Du</span>
                  <input type="date" lang="fr-FR" aria-label="Du" title="Du" className={inputClass + " min-w-0"} value={dateFrom} onChange={e => setDateFrom(e.target.value)} /></label>
                <label className="min-w-0"><span className="sr-only">Au</span>
                  <input type="date" lang="fr-FR" aria-label="Au" title="Au" className={inputClass + " min-w-0"} value={dateTo} onChange={e => setDateTo(e.target.value)} /></label>
                <select aria-label="Filtrer par statut" className={inputClass + " min-w-0" + (hasFilters ? "" : " col-span-2 lg:col-span-1")} value={statusFilter} onChange={e => setStatusFilter(e.target.value as typeof statusFilter)}>
                  <option value="all">Toutes les ventes</option><option value="unpaid">À crédit / impayées</option><option value="returns">Avec retours</option>
                </select>
                {hasFilters && <button onClick={clearFilters} className="h-full min-h-[38px] px-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 transition whitespace-nowrap">Effacer les filtres</button>}
              </div>
              <div className="flex flex-wrap gap-4 mt-3 pt-3 border-t border-slate-100 text-xs text-slate-500">
                <span><b className="text-slate-900">{filtered.length}</b> facture{filtered.length > 1 ? "s" : ""} trouvée{filtered.length > 1 ? "s" : ""}</span>
                <span>Total net : <b className="text-slate-900">{fmtCurrency(filteredTotal)}</b></span>
                {filteredDue > 0.004 && <span>Reste à encaisser : <b className="text-rose-600">{fmtCurrency(filteredDue)}</b></span>}
                {hasFilters && <span className="text-amber-700">Filtres actifs</span>}
              </div>
            </Card>

            <Card className="p-0 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50">
                    <tr className="text-left text-slate-600 uppercase text-xs border-b border-slate-200">
                      <th className="py-3 px-4">Facture</th><th className="py-3 px-4">Date</th>
                      <th className="py-3 px-4 hidden md:table-cell">Client</th><th className="py-3 px-4 hidden sm:table-cell">Caissier</th>
                      <th className="py-3 px-4 hidden lg:table-cell">Paiement</th><th className="py-3 px-4 text-right">Total</th><th className="py-3 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map(s => (
                      <tr key={s.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50/60 cursor-pointer" onClick={() => setDetailId(s.id)}>
                        <td className="py-3 px-4 font-mono text-xs">
                          <div>{s.invoiceNo}</div>
                          <div className="sm:hidden text-[11px] text-slate-500 font-sans mt-0.5">{s.userName} · {s.paymentMethod}</div>
                        </td>
                        <td className="py-3 px-4 text-slate-600">{fmtDate(s.date)}</td>
                        <td className="py-3 px-4 hidden md:table-cell">{s.customerName || "Client passage"}</td>
                        <td className="py-3 px-4 text-slate-600 hidden sm:table-cell">{s.userName}</td>
                        <td className="py-3 px-4 hidden lg:table-cell"><div className="flex gap-1 flex-wrap"><Badge tone="sky">{s.paymentMethod}</Badge><PaymentBadge sale={s} />{(s.returnedTotal ?? 0) > 0 && <Badge tone="rose">Retour</Badge>}</div></td>
                        <td className="py-3 px-4 text-right">
                          <div className="font-bold">{fmtCurrency(s.total)}</div>
                          {(s.returnedTotal ?? 0) > 0 && <div className="text-[11px] text-rose-600">-{fmtCurrency(s.returnedTotal ?? 0)} retourné</div>}
                          {(s.balanceDue ?? 0) > 0.004 && <div className="text-[11px] text-amber-700">reste {fmtCurrency(s.balanceDue ?? 0)}</div>}
                        </td>
                        <td className="py-3 px-4 text-right" onClick={e => e.stopPropagation()}>
                          <button onClick={() => printSale(s)} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-900 hover:text-white text-slate-700 text-xs font-semibold transition" title="Imprimer la facture">
                            <IconPrinter size={14} /> <span className="hidden sm:inline">Imprimer</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filtered.length === 0 && <EmptyState title={hasFilters ? "Aucune facture trouvée" : "Aucune vente"} subtitle={hasFilters ? "Modifiez votre recherche ou les filtres" : "Les ventes apparaîtront ici"} />}
            </Card>
          </div>
        );
      })()}

      {/* ── Détail d'une vente ── */}
      <Modal open={!!detailSale} onClose={() => setDetailId(null)} title={detailSale?.invoiceNo || "Détails"} size="lg">
        {detailSale && (() => {
          const s = detailSale;
          const canReturn = s.items.some(i => i.quantity - (i.returnedQuantity ?? 0) > 0.0005);
          const owed = s.balanceDue ?? 0;
          const cust = customers.find(c => c.id === s.customerId);
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <div className="p-3 bg-slate-50 rounded-xl"><div className="text-[10px] uppercase text-slate-500 font-semibold">Date</div><div className="font-bold mt-0.5">{fmtDate(s.date)}</div></div>
                <div className="p-3 bg-slate-50 rounded-xl"><div className="text-[10px] uppercase text-slate-500 font-semibold">Paiement</div><div className="font-bold mt-0.5">{s.paymentMethod}</div></div>
                <div className="p-3 bg-slate-50 rounded-xl"><div className="text-[10px] uppercase text-slate-500 font-semibold">Client</div><div className="font-bold mt-0.5">{s.customerName || "Client passage"}</div></div>
                <div className="p-3 bg-slate-50 rounded-xl"><div className="text-[10px] uppercase text-slate-500 font-semibold">Caissier</div><div className="font-bold mt-0.5">{s.userName}</div></div>
              </div>
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-600 uppercase">
                    <tr><th className="py-2 px-3 text-left">Article</th><th className="py-2 px-3 text-right">Qté</th><th className="py-2 px-3 text-right hidden sm:table-cell">TVA</th><th className="py-2 px-3 text-right">Total</th></tr>
                  </thead>
                  <tbody>
                    {s.items.map((it, idx) => (
                      <tr key={it.id ?? idx} className="border-t border-slate-100">
                        <td className="py-2 px-3">
                          {it.name}
                          {(it.discountAmount ?? 0) > 0 && <div className="text-[11px] text-emerald-700">{[it.promotionLabel, (it.discountPercent ?? 0) > 0 ? `Remise ${it.discountPercent} %` : ""].filter(Boolean).join(" + ")} (-{fmtCurrency(it.discountAmount ?? 0)})</div>}
                          {(it.returnedQuantity ?? 0) > 0 && <div className="text-[11px] text-rose-600">{it.returnedQuantity} retourné(s)</div>}
                        </td>
                        <td className="py-2 px-3 text-right text-slate-600 whitespace-nowrap">{saleItemQtyLabel(it)}{it.saleUnit === "pack" && <div className="text-[10px] text-slate-400">{it.quantity} unités</div>}</td>
                        <td className="py-2 px-3 text-right text-slate-500 hidden sm:table-cell">{it.taxRate ? `${it.taxRate} %` : "—"}</td>
                        <td className="py-2 px-3 text-right font-semibold">{fmtCurrency(it.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-between items-center p-3 bg-slate-900 text-white rounded-xl">
                <span className="font-black text-lg">TOTAL</span><span className="font-black text-xl">{fmtCurrency(s.total)}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2 bg-slate-50 rounded-lg">TVA incluse<br /><b className="text-sm">{fmtCurrency(s.taxAmount ?? 0)}</b></div>
                <div className="p-2 bg-slate-50 rounded-lg">Encaissé<br /><b className="text-sm">{fmtCurrency(s.amountPaid ?? s.total)}</b></div>
                <div className={`p-2 rounded-lg ${owed > 0.004 ? "bg-rose-50 text-rose-700" : "bg-slate-50"}`}>Reste dû<br /><b className="text-sm">{fmtCurrency(owed)}</b>
                  {owed > 0.004 && s.dueDate && <div className="text-[11px] mt-0.5">{s.dueDate < todayIso() ? "En retard depuis le" : "À payer avant le"} {fmtDate(s.dueDate)}</div>}</div>
                <div className={`p-2 rounded-lg ${(s.returnedTotal ?? 0) > 0 ? "bg-amber-50 text-amber-800" : "bg-slate-50"}`}>Retourné<br /><b className="text-sm">{fmtCurrency(s.returnedTotal ?? 0)}</b></div>
              </div>
              {(s.returns?.length ?? 0) > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-bold uppercase text-slate-500">Avoirs</div>
                  {s.returns!.map(r => (
                    <div key={r.id} className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                      <div className="flex justify-between font-semibold"><span className="font-mono">{r.returnNo} · {fmtDate(r.date)}</span><span>{fmtCurrency(r.total)}</span></div>
                      <div>{r.items.map(i => `${i.quantity} × ${i.name}`).join(", ")}{r.reason && ` — ${r.reason}`}</div>
                      <div className="text-amber-700">{r.creditReduction > 0 && `Créance réduite de ${fmtCurrency(r.creditReduction)}. `}{r.cashRefund > 0 && `Remboursé : ${fmtCurrency(r.cashRefund)} (${r.refundMethod}). `}{!r.restocked && "Non remis en stock."} par {r.userName}</div>
                    </div>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap gap-2 justify-end">
                <Button variant="ghost" onClick={() => setDetailId(null)}>Fermer</Button>
                {owed > 0.004 && cust && <Button variant="success" onClick={() => setSettleFor({ customer: cust, saleId: s.id })}>Encaisser le solde</Button>}
                {canReturn && <Button variant="outline" onClick={() => setReturnSale(s)}>Retour / annulation</Button>}
                <Button variant="outline" onClick={() => { setDetailId(null); printSale(s); }}><IconPrinter size={14} /> Imprimer</Button>
              </div>
            </div>
          );
        })()}
      </Modal>

      {returnSale && <ReturnModal sale={sales.find(s => s.id === returnSale.id) ?? returnSale} onClose={() => setReturnSale(null)} />}
      {settleFor && <SettleModal customer={customers.find(c => c.id === settleFor.customer.id) ?? settleFor.customer} saleId={settleFor.saleId} onClose={() => setSettleFor(null)} />}

      <OpenCashModal open={openCash} onClose={() => setOpenCash(false)} />
      {closeCash && <CloseCashModal session={cashSession} onClose={() => setCloseCash(false)} />}
      <CameraScanner open={cameraOpen} onClose={() => setCameraOpen(false)} onDetect={handleScan} />

      {lastSale && <InvoicePrint sale={lastSale} />}
    </div>
  );
}
