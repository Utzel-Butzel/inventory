# WooCommerce stock updates

Connect the store under **Settings → WooCommerce** with a dedicated WooCommerce
REST API key. Use HTTPS and configure the integration encryption key on the server.
For live order sync, WooCommerce must be able to reach the Inventory webhook URL.
The manual import of recent orders is available for stores without inbound access.

## Send one quantity to the store

1. Enable order sync. Reconcile outstanding orders and refunds before comparing stock.
2. After recording a receipt in Inventory, open **Settings → WooCommerce** and enter
   the item's exact SKU under **Send stock to WooCommerce**.
3. Choose **Compare stock**. Check the store URL, product ID, SKU and both quantities.
4. Choose **Set store stock** within two minutes to replace the WooCommerce quantity
   with the displayed Inventory quantity. This includes zero. Cancel to leave the
   store unchanged.

Use this during a quiet period. Inventory checks the quantities again before sending
the update. A sale between the last check and the write can still change the store
quantity. If confirmation fails, check the product in WooCommerce before trying
again. No automatic retry runs.

This action requires a signed-in user with webhook management, inventory read and
export, and stock read and management permissions. It works for a single simple
product with its own stock management, no backorders and an unambiguous SKU.
The Inventory item must use bulk stock. Variations, serialized items, negative
balances and connections with unresolved order sync errors are excluded.

## Verification

Run `npm run test:woocommerce` and `npm run test:woocommerce-export`.
Set `TEST_DATABASE_URL` to a disposable PostgreSQL database to include concurrent
confirmations and tenant isolation. The tests simulate the store without sending
requests to a live shop.
