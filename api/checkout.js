// Abre el pago de Stripe.
// Mensual: 3,49 € el primer mes (solo la primera vez) y luego 4,99 €/mes.
// 3 meses: 9,99 € cada 3 meses (sin el descuento del primer mes).
import { admin, env, handler, json, HttpError, requireUser, getAccount, isActive, readBody } from "./_lib/common.js";
import { stripe } from "./_lib/stripe.js";

// Precio de 3 meses: se crea una sola vez en Stripe (mismo producto que el mensual) y luego se reutiliza
const QUARTER_KEY = "ifacelis_pro_3_meses";
async function quarterlyPrice(s) {
  const found = await s.prices.list({ lookup_keys: [QUARTER_KEY], active: true, limit: 1 });
  if (found.data[0]) return found.data[0].id;
  const monthly = await s.prices.retrieve(env("STRIPE_PRICE_ID"));
  const product = typeof monthly.product === "string" ? monthly.product : monthly.product.id;
  const p = await s.prices.create({
    product, currency: monthly.currency || "eur", unit_amount: 999,
    recurring: { interval: "month", interval_count: 3 },
    ...(monthly.tax_behavior && monthly.tax_behavior !== "unspecified" ? { tax_behavior: monthly.tax_behavior } : {}),
    lookup_key: QUARTER_KEY, nickname: "Ifacelis Pro · 3 meses",
  });
  return p.id;
}

export const POST = handler(async (request) => {
  const body = await readBody(request).catch(() => ({}));
  const quarterly = body?.plan === "trimestral";
  const user = await requireUser(request);
  const uid = user.id;
  const account = await getAccount(uid);
  if (isActive(account)) throw new HttpError(400, "Ya tienes Ifacelis Pro.");
  if (user.is_anonymous || !user.email) throw new HttpError(400, "Añade y confirma tu correo antes de pagar.");
  if (account.sub_status === "none" && !account.free_scan_used)
    throw new HttpError(400, "Primero haz tu escaneo gratis.");

  const s = stripe();
  let customer = account.stripe_customer_id;
  // Si el cliente guardado no existe en este modo de Stripe (p. ej. era de las pruebas), creamos uno nuevo
  if (customer) {
    try { const c = await s.customers.retrieve(customer); if (c.deleted) customer = null; }
    catch { customer = null; }
  }
  if (!customer) {
    const c = await s.customers.create({ email: user.email, metadata: { user_id: uid } });
    customer = c.id;
    await admin().from("accounts").update({ stripe_customer_id: customer }).eq("user_id", uid);
  }

  const appUrl = env("APP_URL", "https://www.ifacelis.com").replace(/\/$/, "");
  const firstTime = account.sub_status === "none";
  const coupon = env("STRIPE_COUPON_ID", "");

  const session = await s.checkout.sessions.create({
    mode: "subscription",
    customer,
    client_reference_id: uid,
    line_items: [{ price: quarterly ? await quarterlyPrice(s) : env("STRIPE_PRICE_ID"), quantity: 1 }],
    ...(!quarterly && firstTime && coupon ? { discounts: [{ coupon }] } : { allow_promotion_codes: true }),
    subscription_data: { metadata: { user_id: uid, plan: quarterly ? "trimestral" : "mensual" } },
    locale: "es",
    success_url: `${appUrl}/app/?pago=ok`,
    cancel_url: `${appUrl}/app/?pago=cancelado`,
  });
  return json({ url: session.url });
});
