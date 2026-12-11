// Store API for the Aradhya Pay UPI flow. Runs as a Cloudflare Worker and locally.
const PRODUCT = {
  id: "wallpaper-pack",
  name: "Aradhya Gradient Wallpaper Pack",
  price: 10,
  currency: "INR",
  assetPath: "/img/wallpaper.png",
  downloadName: "aradhya-wallpaper.png",
};

const MIME = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  ico: "image/x-icon",
};

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function payBase(env) {
  return (env.PAY_BASE_URL || "https://upi.aradhyaerp.in").replace(/\/+$/, "");
}

function gatewayHeaders(env) {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Merchant-Id": env.MERCHANT_ID || "",
    "X-Merchant-Key": env.MERCHANT_KEY || "",
  };
}

function pickCheckoutUrl(body, paymentId, env) {
  const d = body?.data ?? body ?? {};
  return (
    d.checkoutUrl ||
    d.checkout_url ||
    d.paymentUrl ||
    d.payment_url ||
    d.url ||
    (paymentId ? `${payBase(env)}/checkout/${paymentId}` : null)
  );
}

function pickPaymentId(body) {
  const d = body?.data ?? body ?? {};
  return d.id || d.paymentId || d.payment_id || d.orderId || d.order_id || null;
}

function pickStatus(body) {
  const d = body?.data ?? body ?? {};
  const raw = d.status ?? d.paymentStatus ?? d.payment_status ?? d.state ?? "";
  const value = String(raw).toLowerCase();
  if (["success", "paid", "completed", "complete", "captured", "settled"].includes(value)) return "paid";
  if (["failed", "failure", "cancelled", "canceled", "expired", "rejected"].includes(value)) return "failed";
  return "pending";
}

function newOrderId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  const suffix = [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `ORD-${stamp}-${suffix}`;
}

async function createOrder(request, env) {
  if (!env.MERCHANT_ID || !env.MERCHANT_KEY) {
    return json(500, { error: "The shop has no payment credentials on the server." });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json(400, { error: "The request is not valid JSON." });
  }

  const name = String(payload?.name ?? "").trim();
  const mobile = String(payload?.mobile ?? "").replace(/\D/g, "");

  if (name.length < 2 || name.length > 60) return json(400, { error: "Enter your name (at least 2 letters)." });
  if (!/^\d{10}$/.test(mobile)) return json(400, { error: "Enter a 10 digit mobile number." });

  const orderId = newOrderId();
  let response;
  try {
    response = await fetch(`${payBase(env)}/api/v1/payments`, {
      method: "POST",
      headers: gatewayHeaders(env),
      body: JSON.stringify({
        orderId,
        amount: PRODUCT.price,
        currency: PRODUCT.currency,
        customerName: name,
        customerMobile: mobile,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    return json(502, { error: `Could not reach the payment gateway (${error.message}). Try again in a minute.` });
  }

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { error: text.slice(0, 300) };
  }

  if (!response.ok) {
    const message = String(body?.error || body?.message || "");
    const busy = body?.code === "OBSERVERS_UNHEALTHY" || response.status === 503;
    const badMerchant = /merchant not found|merchant .*not configured/i.test(message);
    return json(502, {
      error: busy
        ? "Payments are paused on the gateway right now: its UPI message observer is offline. Try again later."
        : badMerchant
        ? "The server has the wrong payment credentials. Set MERCHANT_ID and MERCHANT_KEY to your real Aradhya Pay values in the hosting settings, then redeploy."
        : message || "The payment gateway refused the order.",
    });
  }

  const paymentId = pickPaymentId(body);
  const checkoutUrl = pickCheckoutUrl(body, paymentId, env);

  if (!paymentId) {
    return json(502, { error: "The payment gateway did not return an order id.", gatewayResponse: body });
  }
  if (!checkoutUrl) {
    return json(502, { error: "The payment gateway did not return a checkout link." });
  }

  return json(201, {
    orderId,
    paymentId,
    checkoutUrl,
    amount: PRODUCT.price,
    currency: PRODUCT.currency,
  });
}

async function paymentStatus(env, paymentId) {
  const response = await fetch(`${payBase(env)}/api/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: "GET",
    headers: gatewayHeaders(env),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

async function handleStatus(env, paymentId) {
  if (!env.MERCHANT_ID || !env.MERCHANT_KEY) {
    return json(500, { error: "The shop has no payment credentials on the server." });
  }
  try {
    const body = await paymentStatus(env, paymentId);
    return json(200, { paymentId, status: pickStatus(body), amount: PRODUCT.price, currency: PRODUCT.currency });
  } catch (error) {
    return json(502, { error: `Could not reach the payment gateway (${error.message}).` });
  }
}

async function handleDownload(request, env, paymentId) {
  if (!env.MERCHANT_ID || !env.MERCHANT_KEY) {
    return json(500, { error: "The shop has no payment credentials on the server." });
  }

  let status = "pending";
  try {
    status = pickStatus(await paymentStatus(env, paymentId));
  } catch {
    return json(502, { error: "Could not check the payment right now. Try again." });
  }
  if (status !== "paid") return json(402, { error: "This order is not paid yet." });

  const assetUrl = new URL(PRODUCT.assetPath, request.url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
  if (!asset.ok) return json(500, { error: "The product file is missing on the server." });

  const buffer = await asset.arrayBuffer();
  return new Response(buffer, {
    status: 200,
    headers: {
      "content-type": "image/png",
      "content-length": String(buffer.byteLength),
      "content-disposition": `attachment; filename="${PRODUCT.downloadName}"`,
      "cache-control": "no-store",
    },
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    try {
      if (request.method === "POST" && pathname === "/api/orders") return await createOrder(request, env);

      const statusMatch = pathname.match(/^\/api\/orders\/([^/]+)$/);
      if (request.method === "GET" && statusMatch) {
        return await handleStatus(env, decodeURIComponent(statusMatch[1]));
      }

      const downloadMatch = pathname.match(/^\/download\/([^/]+)$/);
      if (request.method === "GET" && downloadMatch) {
        return await handleDownload(request, env, decodeURIComponent(downloadMatch[1]));
      }

      if (request.method !== "GET" && request.method !== "HEAD") {
        return json(405, { error: "Method not allowed" });
      }
      return await env.ASSETS.fetch(request);
    } catch (error) {
      return json(500, { error: error.message });
    }
  },
};
