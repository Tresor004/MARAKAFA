<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\SoftDeletes;

class Customer extends Model
{
    use SoftDeletes;

    protected $fillable = [
        'name', 'phone', 'email', 'address', 'total_purchases', 'credit_limit',
        'reminder_every_days', 'last_reminded_at', 'last_dunned_at', 'dunning_count',
    ];

    protected $casts = [
        'total_purchases' => 'float', 'credit_limit' => 'float',
        'reminder_every_days' => 'integer', 'last_reminded_at' => 'date', 'last_dunned_at' => 'datetime', 'dunning_count' => 'integer',
    ];

    /** Ajoute le solde dû, la part échue et la plus proche échéance non réglée (pour Present::customer). */
    public function scopeWithCreditSummary(Builder $q): Builder
    {
        $today = today()->toDateString();

        return $q->withSum('sales', 'balance_due')
            ->withSum(['sales as overdue_sum' => fn ($s) => $s->where('balance_due', '>', 0.004)->whereDate('due_date', '<', $today)], 'balance_due')
            ->withMin(['sales as next_due_date' => fn ($s) => $s->where('balance_due', '>', 0.004)], 'due_date');
    }

    public function sales(): HasMany
    {
        return $this->hasMany(Sale::class);
    }
}
