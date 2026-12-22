<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\SoftDeletes;

class Product extends Model
{
    use SoftDeletes;

    protected $fillable = [
        'name', 'category_id', 'price', 'cost', 'tax_rate',
        'stock', 'min_stock', 'unit', 'barcode', 'expiry_date',
        'sale_mode', 'pack_unit', 'pack_size', 'pack_price',
    ];

    protected $casts = [
        'price'       => 'float',
        'cost'        => 'float',
        'tax_rate'    => 'float',
        'stock'       => 'float',
        'min_stock'   => 'float',
        'expiry_date' => 'date',
        'pack_size'   => 'float',
        'pack_price'  => 'float',
    ];

    public function category(): BelongsTo
    {
        return $this->belongsTo(Category::class);
    }

    public function saleItems(): HasMany
    {
        return $this->hasMany(SaleItem::class);
    }

    public function purchaseItems(): HasMany
    {
        return $this->hasMany(PurchaseItem::class);
    }

    public function losses(): HasMany
    {
        return $this->hasMany(Loss::class);
    }

    // ── Helpers ──────────────────────────────────────────────
    public const RETAIL = 'retail';        // détail uniquement
    public const WHOLESALE = 'wholesale';  // gros uniquement (par conditionnement)
    public const BOTH = 'both';            // gros et détail

    public function sellsRetail(): bool
    {
        return ($this->sale_mode ?: self::RETAIL) !== self::WHOLESALE;
    }

    public function sellsWholesale(): bool
    {
        return in_array($this->sale_mode, [self::WHOLESALE, self::BOTH], true)
            && (float) $this->pack_size > 0 && $this->pack_price !== null;
    }
    public function isLowStock(): bool
    {
        return $this->stock <= $this->min_stock;
    }

    public function isExpired(): bool
    {
        return $this->expiry_date && $this->expiry_date->isPast();
    }

    public function isExpiringSoon(int $days = 15): bool
    {
        return $this->expiry_date
            && $this->expiry_date->isFuture()
            && $this->expiry_date->diffInDays(now()) <= $days;
    }
}
