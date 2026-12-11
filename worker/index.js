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

// Shows whether the two credentials look real, without revealing them.
function credentialReport(env) {
  const id = String(env.MERCHANT_ID ?? "");
  const key = String(env.MERCHANT_KEY ?? "");
  const base = String(env.PAY_BASE_URL ?? "");

  const placeholder = (value) =>
    ["your-merchant-id", "your-api-key", "your_merchant_id", "your_api_key"].includes(value.trim().toLowerCase());

  const idLooksReal = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const keyLooksReal = /^ap_(live|test)_[0-9a-f]{32,}$/i.test(key);

  return {
    checked: new Date().toISOString(),
    merchantId: {
      set: id.length > 0,
      length: id.length,
      hasSpacesOrQuotes: /[\s"']/.test(id),
      placeholder: placeholder(id),
      looksReal: idLooksReal,
      expected: "36 characters, like 00000000-0000-0000-0000-000000000000",
    },
    merchantKey: {
      set: key.length > 0,
      length: key.length,
      hasSpacesOrQuotes: /[\s"']/.test(key),
      placeholder: placeholder(key),
      looksReal: keyLooksReal,
      expected: "ap_live_ ke baad 40 hex characters (total 48)",
    },
    payBaseUrl: { set: base.length > 0, length: base.length },
  };
}

function healthPage(env) {
  const r = credentialReport(env);
  const row = (label, item, isKey) => {
    const verdict = !item.set
      ? "set nahi hai"
      : item.placeholder
      ? `placeholder hai (${item.length} characters)`
      : item.hasSpacesOrQuotes
      ? `space ya quote hai (${item.length} characters)`
      : item.looksReal
      ? `theek lagti hai (${item.length} characters)`
      : `shak hai (${item.length} characters)`;
    const color = item.set && item.looksReal ? "#1a7f37" : "#b42318";
    return `<tr><td>${label}</td><td style="color:${color};font-weight:600">${verdict}</td></tr>`;
  };
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Payment settings check</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:40px auto;padding:0 20px;color:#111}
 table{border-collapse:collapse;width:100%}td{padding:10px;border-bottom:1px solid #e5e7eb}
 p{color:#4b5563;font-size:14px}</style>
<h1>Payment settings check</h1>
<p>Yeh page sirf lambai (length) batata hai. Key ya id kabhi nahi dikhati.</p>
<table>${row("MERCHANT_ID", r.merchantId, false)}${row("MERCHANT_KEY", r.merchantKey, true)}</table>
<p>Expected: MERCHANT_ID = 36 characters. MERCHANT_KEY = 48 characters, shuru <code>ap_live_</code> se.</p>
<p>PAY_BASE_URL: ${r.payBaseUrl.set ? `set hai (${r.payBaseUrl.length} characters)` : "set nahi hai"}.</p>
<p>Checked: ${r.checked}</p>`,
    { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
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
      if (request.method === "GET" && pathname === "/api/health") return json(200, credentialReport(env));
      if (request.method === "GET" && pathname === "/health") return healthPage(env);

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
