import * as migration_20261024_074830_rename_promo_discount_percent from './20261024_074830_rename_promo_discount_percent';
import * as migration_20261025_100000_seed_warehouses from './20261025_100000_seed_warehouses';
import * as migration_20261026_100000_seed_cash_accounts from './20261026_100000_seed_cash_accounts';
import * as migration_20261027_100000_backfill_customer_moves from './20261027_100000_backfill_customer_moves';
import * as migration_20261027_110000_customer_balance_debts from './20261027_110000_customer_balance_debts';
import * as migration_20261028_100000_opening_stock_warehouse from './20261028_100000_opening_stock_warehouse';
import * as migration_20261122_100000_reserve_pending_orders from './20261122_100000_reserve_pending_orders';
import * as migration_20261122_200000_backfill_order_numbers from './20261122_200000_backfill_order_numbers';
import * as migration_20261209_100000_remove_paid_status from './20261209_100000_remove_paid_status';
import * as migration_20261209_200000_allocate_customer_prepayments from './20261209_200000_allocate_customer_prepayments';
import * as migration_20261214_100000_sender_divisions from './20261214_100000_sender_divisions';
import * as migration_20261228_100000_localize_product_description from './20261228_100000_localize_product_description';

export const migrations = [
  {
    up: migration_20261024_074830_rename_promo_discount_percent.up,
    down: migration_20261024_074830_rename_promo_discount_percent.down,
    name: '20261024_074830_rename_promo_discount_percent'
  },
  {
    up: migration_20261025_100000_seed_warehouses.up,
    down: migration_20261025_100000_seed_warehouses.down,
    name: '20261025_100000_seed_warehouses'
  },
  {
    up: migration_20261026_100000_seed_cash_accounts.up,
    down: migration_20261026_100000_seed_cash_accounts.down,
    name: '20261026_100000_seed_cash_accounts'
  },
  {
    up: migration_20261027_100000_backfill_customer_moves.up,
    down: migration_20261027_100000_backfill_customer_moves.down,
    name: '20261027_100000_backfill_customer_moves'
  },
  {
    up: migration_20261027_110000_customer_balance_debts.up,
    down: migration_20261027_110000_customer_balance_debts.down,
    name: '20261027_110000_customer_balance_debts'
  },
  {
    up: migration_20261028_100000_opening_stock_warehouse.up,
    down: migration_20261028_100000_opening_stock_warehouse.down,
    name: '20261028_100000_opening_stock_warehouse'
  },
  {
    up: migration_20261122_100000_reserve_pending_orders.up,
    down: migration_20261122_100000_reserve_pending_orders.down,
    name: '20261122_100000_reserve_pending_orders'
  },
  {
    up: migration_20261122_200000_backfill_order_numbers.up,
    down: migration_20261122_200000_backfill_order_numbers.down,
    name: '20261122_200000_backfill_order_numbers'
  },
  {
    up: migration_20261209_100000_remove_paid_status.up,
    down: migration_20261209_100000_remove_paid_status.down,
    name: '20261209_100000_remove_paid_status'
  },
  {
    up: migration_20261209_200000_allocate_customer_prepayments.up,
    down: migration_20261209_200000_allocate_customer_prepayments.down,
    name: '20261209_200000_allocate_customer_prepayments'
  },
  {
    up: migration_20261214_100000_sender_divisions.up,
    down: migration_20261214_100000_sender_divisions.down,
    name: '20261214_100000_sender_divisions'
  },
  {
    up: migration_20261228_100000_localize_product_description.up,
    down: migration_20261228_100000_localize_product_description.down,
    name: '20261228_100000_localize_product_description'
  },
];
