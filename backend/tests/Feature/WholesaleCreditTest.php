<?php

namespace Tests\Feature;

use App\Models\AppNotification;
use App\Models\Customer;
use App\Models\Product;
use App\Models\Sale;
use App\Models\ShopSetting;
use App\Services\NotificationService;
use Illuminate\Support\Carbon;
use Tests\ApiTestCase;

class WholesaleCreditTest extends ApiTestCase
{
    private function addProduct(array $data)
    {
        return $this->as($this->admin)->postJson('/api/actions', ['kind' => 'product.add', 'payload' => $data + [
            'category' => 'Boissons', 'unit' => 'bouteille', 'cost' => 400, 'minStock' => 0,
        ]]);
    }

    private function sell(array $items, array $extra = [])
    {
        return $this->as($this->cashier)->postJson('/api/sales', ['items' => $items] + $extra);
    }

    // ═════════ Gros / détail ═════════

    public function test_a_product_can_be_sold_both_by_unit_and_by_pack(): void
    {
        $this->addProduct(['name' => 'Eau 1,5 L', 'price' => 500, 'stock' => 48, 'saleMode' => 'both', 'packUnit' => 'carton', 'packSize' => 12, 'packPrice' => 5400])->assertOk();
        $p = Product::where('name', 'Eau 1,5 L')->firstOrFail();
        $this->getJson('/api/products')->assertJsonFragment(['name' => 'Eau 1,5 L', 'saleMode' => 'both', 'packUnit' => 'carton', 'packSize' => 12, 'packPrice' => 5400]);

        $res = $this->sell([
            ['productId' => $p->id, 'quantity' => 2, 'unit' => 'pack'],   // 2 cartons = 24 bouteilles à 5 400
            ['productId' => $p->id, 'quantity' => 3],                      // 3 bouteilles au détail
        ])->assertCreated();

        $this->assertEquals(2 * 5400 + 3 * 500, $res->json('sale.total'));
        $this->assertEquals(48 - 24 - 3, $p->fresh()->stock);
        $pack = collect($res->json('sale.items'))->firstWhere('saleUnit', 'pack');
        $this->assertEquals(24, $pack['quantity']);
        $this->assertEquals(2, $pack['packQuantity']);
        $this->assertSame('carton', $pack['packUnit']);
        $this->assertEquals(10800, $pack['total']);
    }

    public function test_wholesale_only_products_refuse_unit_sales_and_retail_only_refuse_packs(): void
    {
        $this->addProduct(['name' => 'Ciment', 'price' => 125, 'stock' => 400, 'saleMode' => 'wholesale', 'packUnit' => 'sac', 'packSize' => 50, 'packPrice' => 6000])->assertOk();
        $ciment = Product::where('name', 'Ciment')->firstOrFail();

        $this->sell([['productId' => $ciment->id, 'quantity' => 1]])->assertStatus(422)->assertJsonValidationErrors('items');
        $this->sell([['productId' => $ciment->id, 'quantity' => 1, 'unit' => 'pack']])->assertCreated();
        $this->assertEquals(350, $ciment->fresh()->stock);

        $riz = $this->product('100001'); // détail uniquement
        $this->sell([['productId' => $riz->id, 'quantity' => 1, 'unit' => 'pack']])->assertStatus(422)->assertJsonValidationErrors('items');
    }

    public function test_pack_stock_is_checked_in_units(): void
    {
        $this->addProduct(['name' => 'Jus', 'price' => 300, 'stock' => 10, 'saleMode' => 'both', 'packUnit' => 'pack', 'packSize' => 6, 'packPrice' => 1600])->assertOk();
        $jus = Product::where('name', 'Jus')->firstOrFail();
        $this->sell([['productId' => $jus->id, 'quantity' => 2, 'unit' => 'pack']])->assertStatus(422); // 12 > 10
        $this->assertEquals(10, $jus->fresh()->stock);
    }

    public function test_wholesale_requires_a_complete_packaging(): void
    {
        $this->addProduct(['name' => 'Huile', 'price' => 1000, 'saleMode' => 'both', 'packUnit' => 'carton'])
            ->assertStatus(422)->assertJsonValidationErrors(['packSize', 'packPrice']);
        $this->assertDatabaseMissing('products', ['name' => 'Huile']);

        // passage au gros d'un produit existant : conditionnement exigé
        $riz = $this->product('100001');
        $this->postJson('/api/actions', ['kind' => 'product.update', 'payload' => ['id' => $riz->id, 'data' => ['saleMode' => 'wholesale']]])
            ->assertStatus(422)->assertJsonValidationErrors('packUnit');
        $this->postJson('/api/actions', ['kind' => 'product.update', 'payload' => ['id' => $riz->id, 'data' => ['saleMode' => 'both', 'packUnit' => 'sac', 'packSize' => 5, 'packPrice' => 40000]]])
            ->assertOk();
        $this->assertSame('both', $riz->fresh()->sale_mode);
    }

    // ═════════ Crédit : échéance, rappels, relances ═════════

    private function creditClient(): Customer
    {
        return Customer::create(['name' => 'Thomas', 'phone' => '+221 77 000 00 00']);
    }

    public function test_credit_sales_get_a_due_date(): void
    {
        $c = $this->creditClient();
        $riz = $this->product('100001');

        $this->sell([['productId' => $riz->id, 'quantity' => 1]], ['customerId' => $c->id, 'paid' => 0, 'dueDate' => today()->subDay()->toDateString()])
            ->assertStatus(422)->assertJsonValidationErrors('dueDate');

        $due = today()->addDays(10)->toDateString();
        $this->sell([['productId' => $riz->id, 'quantity' => 1]], ['customerId' => $c->id, 'paid' => 0, 'dueDate' => $due])
            ->assertCreated()->assertJsonPath('sale.dueDate', $due);

        // sans date : délai par défaut de la boutique
        ShopSetting::instance()->update(['credit_default_days' => 7]);
        $this->sell([['productId' => $riz->id, 'quantity' => 1]], ['customerId' => $c->id, 'paid' => 1000])
            ->assertCreated()->assertJsonPath('sale.dueDate', today()->addDays(7)->toDateString());

        // payé comptant : pas d'échéance
        $this->sell([['productId' => $riz->id, 'quantity' => 1]])->assertCreated()->assertJsonPath('sale.dueDate', null);

        $this->as($this->admin)->getJson('/api/customers')->assertJsonFragment(['name' => 'Thomas', 'nextDueDate' => today()->addDays(7)->toDateString(), 'overdueAmount' => 0]);
    }

    public function test_overdue_credit_is_notified_once_then_reminded_at_the_chosen_frequency(): void
    {
        $c = $this->creditClient();
        $c->update(['reminder_every_days' => 3]);
        $this->sell([['productId' => $this->product('100001')->id, 'quantity' => 1]], ['customerId' => $c->id, 'paid' => 0, 'dueDate' => today()->addDays(2)->toDateString()])->assertCreated();
        $svc = app(NotificationService::class);
        $count = fn (string $t) => AppNotification::where('title', $t)->count();

        // J0 : rappel (non échu)
        $svc->runCreditReminders();
        $this->assertSame(1, $count('Rappel de crédit'));
        $svc->runCreditReminders(); // même jour : rien de plus
        $this->assertSame(1, $count('Rappel de crédit'));

        // J+3 : échéance dépassée (J+2) → alerte de retard immédiate
        Carbon::setTestNow(now()->addDays(3));
        $svc->runCreditReminders();
        $this->assertSame(1, $count('Crédit en retard'));
        $this->assertNotNull(Sale::first()->overdue_notified_at);
        $this->as($this->admin)->getJson('/api/customers')->assertJsonFragment(['name' => 'Thomas', 'overdueAmount' => 8500]);

        // J+4, J+5 : rien (fréquence 3 jours) ; J+6 : nouveau rappel
        Carbon::setTestNow(now()->addDay());
        $svc->runCreditReminders();
        Carbon::setTestNow(now()->addDay());
        $svc->runCreditReminders();
        $this->assertSame(1, $count('Crédit en retard'));
        Carbon::setTestNow(now()->addDay());
        $svc->runCreditReminders();
        $this->assertSame(2, $count('Crédit en retard'));

        // destinataires : employés ayant accès aux clients
        $this->assertSame('customers', AppNotification::where('title', 'Crédit en retard')->first()->permission);
        Carbon::setTestNow();
    }

    public function test_reminders_can_be_disabled_per_customer(): void
    {
        $c = $this->creditClient();
        $this->as($this->admin)->postJson('/api/actions', ['kind' => 'customer.update', 'payload' => ['id' => $c->id, 'data' => ['reminderEveryDays' => 0]]])->assertOk();
        $this->sell([['productId' => $this->product('100001')->id, 'quantity' => 1]], ['customerId' => $c->id, 'paid' => 0])->assertCreated();

        app(NotificationService::class)->runCreditReminders();
        $this->assertSame(0, AppNotification::where('title', 'Rappel de crédit')->count());
    }

    public function test_dunning_is_recorded(): void
    {
        $c = $this->creditClient();
        $this->as($this->cashier)->postJson("/api/customers/{$c->id}/dunning", ['channel' => 'whatsapp'])
            ->assertOk()->assertJsonPath('dunningCount', 1)->assertJsonPath('lastRemindedAt', today()->toDateString());
        $this->postJson("/api/customers/{$c->id}/dunning", ['channel' => 'pigeon'])->assertStatus(422);
        $this->assertNotNull($c->fresh()->last_dunned_at);
    }

    public function test_credit_settings_are_saved(): void
    {
        $this->as($this->admin)->putJson('/api/settings', ['creditDefaultDays' => 15, 'debtReminderDays' => 7])->assertOk()
            ->assertJsonPath('creditDefaultDays', 15)->assertJsonPath('debtReminderDays', 7);
    }
}
