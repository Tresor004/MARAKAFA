<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/** Ouverture de caisse : montant de la journée de la veille déclaré par le caissier. */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('cash_sessions', function (Blueprint $table) {
            $table->decimal('previous_day_amount', 16, 2)->nullable()->after('opening_float');
        });
    }

    public function down(): void
    {
        Schema::table('cash_sessions', fn (Blueprint $t) => $t->dropColumn('previous_day_amount'));
    }
};
