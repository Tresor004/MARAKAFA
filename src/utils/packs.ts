import { Product, SaleItem } from "../types";

/**
 * Vente en gros / au détail.
 * Le stock est toujours compté en unités de détail (bouteille, kg, pièce…). Un produit vendu en gros a un
 * conditionnement (carton, sac, casier…) de `packSize` unités, vendu au prix de gros `packPrice`.
 */

export const SALE_MODES = [
  { value: "retail", label: "Au détail", hint: "Vendu à l'unité (pièce, kg, litre…)" },
  { value: "wholesale", label: "En gros", hint: "Vendu uniquement par conditionnement (carton, sac…)" },
  { value: "both", label: "Gros et détail", hint: "Vendu à l'unité et par conditionnement" },
] as const;

export const UNIT_SUGGESTIONS = ["pièce", "kg", "g", "litre", "bouteille", "boîte", "sachet", "paquet", "canette", "rouleau", "tablette", "mètre"];
export const PACK_SUGGESTIONS = ["carton", "sac", "casier", "pack", "fardeau", "paquet", "boîte", "bidon", "palette", "douzaine"];

export const sellsRetail = (p: Pick<Product, "saleMode">) => (p.saleMode ?? "retail") !== "wholesale";
export const sellsWholesale = (p: Pick<Product, "saleMode" | "packSize" | "packPrice">) =>
  (p.saleMode === "wholesale" || p.saleMode === "both") && (p.packSize ?? 0) > 0 && p.packPrice != null;

const n3 = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");

/** 50 unités avec des cartons de 12 → { packs: 4, rest: 2 } */
export function splitPacks(qty: number, packSize: number) {
  if (!(packSize > 0)) return { packs: 0, rest: qty };
  const packs = Math.floor((qty + 1e-9) / packSize);
  return { packs, rest: Math.round((qty - packs * packSize) * 1000) / 1000 };
}

/** « 4 cartons + 2 bouteilles » (ou simplement « 50 bouteilles » sans conditionnement) */
export function fmtStockDetail(p: Product, qty = p.stock): string {
  const unit = p.unit || "unité";
  if (!sellsWholesale(p)) return `${n3(qty)} ${unit}`;
  const { packs, rest } = splitPacks(qty, p.packSize as number);
  const parts = [];
  if (packs > 0) parts.push(`${packs} ${p.packUnit}${packs > 1 && !/[sx]$/.test(p.packUnit || "") ? "s" : ""}`);
  if (rest > 0 || packs === 0) parts.push(`${n3(rest)} ${unit}`);
  return parts.join(" + ");
}

/** Libellé d'une ligne vendue : « 2 cartons de 12 » ou « 3 bouteille ». */
export function saleItemQtyLabel(i: SaleItem): string {
  if (i.saleUnit === "pack" && i.packQuantity) {
    return `${n3(i.packQuantity)} ${i.packUnit ?? "colis"}${i.packQuantity > 1 && !/[sx]$/.test(i.packUnit || "") ? "s" : ""} de ${n3(i.packSize ?? 0)}`;
  }
  return n3(i.quantity);
}

/** Prix affiché pour une ligne : prix du conditionnement en gros, sinon prix unitaire. */
export const saleItemUnitPrice = (i: SaleItem) => (i.saleUnit === "pack" && i.packPrice != null ? i.packPrice : i.price);

/** Convertit une saisie (« 1 500 », « 2,5 ») en nombre ; vide → null. */
export function parseNum(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/\s/g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Nombre → texte de champ, vide pour null/undefined (jamais de « 0 » imposé par défaut). */
export const numStr = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n));

/** Date du jour (fuseau local) au format AAAA-MM-JJ. */
export function todayIso(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Fréquences de rappel des créances proposées (en jours ; 0 = jamais). */
export const REMINDER_CHOICES = [
  { value: 1, label: "Chaque jour" },
  { value: 2, label: "Tous les 2 jours" },
  { value: 3, label: "Tous les 3 jours" },
  { value: 7, label: "Chaque semaine" },
  { value: 14, label: "Toutes les 2 semaines" },
  { value: 30, label: "Chaque mois" },
  { value: 0, label: "Jamais" },
] as const;

export const reminderLabel = (days: number) =>
  REMINDER_CHOICES.find(c => c.value === days)?.label ?? `Tous les ${days} jours`;
