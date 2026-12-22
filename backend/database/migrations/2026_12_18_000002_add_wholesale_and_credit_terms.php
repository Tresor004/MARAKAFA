<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * 1. Vente en gros / au détail : un produit peut avoir un conditionnement (carton, sac, casier…) contenant
 *    `pack_size` unités, vendu au prix de gros `pack_price`. Le stock reste compté en unités de détail.
 * 2. Crédit client : date limite de paiement sur chaque vente à crédit, rappels périodiques et relances.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('products', function (Blueprint $table) {
            $table->string('sale_mode', 10)->default('retail')->after('unit'); // retail | wholesale | both
            $table->string('pack_unit', 30)->nullable()->after('sale_mode');   // ex. carton, sac, casier
            $table->decimal('pack_size', 12, 3)->nullable()->after('pack_unit'); // unités de détail par conditionnement
            $table->decimal('pack_price', 14, 2)->nullable()->after('pack_size'); // prix de gros TTC du conditionnement
        });

        Schema::table('sale_items', function (Blueprint $table) {
            $table->string('sale_unit', 10)->default('unit'); // unit (détail) | pack (gros)
            $table->string('pack_unit', 30)->nullable();
            $table->decimal('pack_size', 12, 3)->nullable();
            $table->decimal('pack_quantity', 12, 3)->nullable(); // nombre de conditionnements vendus
            $table->decimal('pack_price', 14, 2)->nullable();
        });

        Schema::table('sales', function (Blueprint $table) {
            $table->date('due_date')->nullable();                 // date limite de paiement du crédit
            $table->timestamp('overdue_notified_at')->nullable(); // alerte « échéance dépassée » déjà envoyée
        });

        Schema::table('customers', function (Blueprint $table) {
            $table->unsignedSmallInteger('reminder_every_days')->nullable(); // null = réglage de la boutique, 0 = jamais
            $table->date('last_reminded_at')->nullable();
            $table->timestamp('last_dunned_at')->nullable();                 // dernière relance envoyée au client
            $table->unsignedInteger('dunning_count')->default(0);
        });

        Schema::table('shop_settings', function (Blueprint $table) {
            $table->unsignedSmallInteger('credit_default_days')->default(30); // délai de paiement proposé
            $table->unsignedSmallInteger('debt_reminder_days')->default(3);   // rappel des créances (0 = jamais)
        });

        // Crédits existants : échéance à 30 jours après la vente.
        DB::table('sales')->where('balance_due', '>', 0.004)->whereNull('due_date')->orderBy('id')
            ->each(function ($s) {
                DB::table('sales')->where('id', $s->id)->update([
                    'due_date' => \Illuminate\Support\Carbon::parse($s->sale_date)->addDays(30)->toDateString(),
                ]);
            });
    }

    public function down(): void
    {
        Schema::table('shop_settings', fn (Blueprint $t) => $t->dropColumn(['credit_default_days', 'debt_reminder_days']));
        Schema::table('customers', fn (Blueprint $t) => $t->dropColumn(['reminder_every_days', 'last_reminded_at', 'last_dunned_at', 'dunning_count']));
        Schema::table('sales', fn (Blueprint $t) => $t->dropColumn(['due_date', 'overdue_notified_at']));
        Schema::table('sale_items', fn (Blueprint $t) => $t->dropColumn(['sale_unit', 'pack_unit', 'pack_size', 'pack_quantity', 'pack_price']));
        Schema::table('products', fn (Blueprint $t) => $t->dropColumn(['sale_mode', 'pack_unit', 'pack_size', 'pack_price']));
    }
};
