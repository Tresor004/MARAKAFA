<?php

namespace Tests;

use App\Models\CashSession;
use App\Models\Product;
use App\Models\User;
use Database\Seeders\CategoriesAndProductsSeeder;
use Database\Seeders\RoleSeeder;
use Database\Seeders\ShopSettingsSeeder;
use Database\Seeders\UserSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Laravel\Sanctum\Sanctum;

abstract class ApiTestCase extends TestCase
{
    use RefreshDatabase;

    protected User $admin;
    protected User $manager;
    protected User $cashier;

    /** Caisse fermée = vente impossible : par défaut chaque compte de test a déjà sa caisse ouverte. */
    protected bool $openTills = true;

    protected function setUp(): void
    {
        parent::setUp();

        $this->seed([RoleSeeder::class, UserSeeder::class, ShopSettingsSeeder::class, CategoriesAndProductsSeeder::class]);

        $this->admin = User::where('email', 'admin@himarket.sn')->firstOrFail();
        $this->manager = User::where('email', 'ibrahima@himarket.sn')->firstOrFail();
        $this->cashier = User::where('email', 'fatou@himarket.sn')->firstOrFail();

        if ($this->openTills) {
            foreach ([$this->admin, $this->manager, $this->cashier] as $u) {
                $this->openTill($u);
            }
        }
    }

    /** Ouvre directement une caisse (sans passer par l'API ni notifier). */
    protected function openTill(User $user, float $float = 0): CashSession
    {
        return CashSession::where('user_id', $user->id)->where('status', 'open')->first()
            ?? CashSession::create(['user_id' => $user->id, 'opened_at' => now(), 'opening_float' => $float, 'previous_day_amount' => 0, 'status' => 'open']);
    }

    protected function as(User $user): static
    {
        Sanctum::actingAs($user);

        return $this;
    }

    protected function product(string $barcode): Product
    {
        return Product::where('barcode', $barcode)->firstOrFail();
    }
}
