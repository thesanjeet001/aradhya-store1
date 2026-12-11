// Small single-product store with Aradhya Pay (UPI) checkout.
// No dependencies: plain node:http so it runs with just `node server.js`.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function loadEnv(file) {
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const i = t.indexOf("=");
      const key = t.slice(0, i).trim();
      const value = t.slice(i + 1).trim().replace(/^["']|["']$/g, "");
      // The .env file wins over an inherited variable (for example a global PORT).
      process.env[key] = value;
    }
  } catch {
    // .env is optional when the variables come from the environment
  }
}

loadEnv(path.join(ROOT, ".env"));

const PAY_BASE_URL = (process.env.PAY_BASE_URL || "https://upi.aradhyaerp.in").replace(/\/$/, "");
const MERCHANT_ID = process.env.MERCHANT_ID || "";
const MERCHANT_KEY = process.env.MERCHANT_KEY || "";
const PORT = Number(process.env.PORT || 3100);
const PUBLIC_DIR = path.join(ROOT, "public");

// The product and its price live here, on the server, so the browser cannot change them.
const PRODUCT = {
  id: "wallpaper-pack",
  name: "Aradhya Gradient Wallpaper Pack",
  price: 10,
  currency: "INR",
  file: path.join(PUBLIC_DIR, "img", "wallpaper.jpg"),
  fileName: "aradhya-wallpaper.jpg",
};

/** @type {Map<string, {orderId: string, paymentId: string|null, checkoutUrl: string|null, status: string, name: string, mobile: string, createdAt: number}>} */
const orders = new Map();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
};

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function readJson(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Request body is too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("Request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function gatewayHeaders() {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-Merchant-Id": MERCHANT_ID,
    "X-Merchant-Key": MERCHANT_KEY,
  };
}

// The success body shape is not documented in detail, so accept the common field names.
function pickCheckoutUrl(body, paymentId) {
  const d = body?.data ?? body ?? {};
  return (
    d.checkoutUrl ||
    d.checkout_url ||
    d.paymentUrl ||
    d.payment_url ||
    d.url ||
    (paymentId ? `${PAY_BASE_URL}/checkout/${paymentId}` : null)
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

async function createPayment(orderId, customerName, customerMobile) {
  const response = await fetch(`${PAY_BASE_URL}/api/v1/payments`, {
    method: "POST",
    headers: gatewayHeaders(),
    body: JSON.stringify({
      orderId,
      amount: PRODUCT.price,
      currency: PRODUCT.currency,
      customerName,
      customerMobile,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  const text = await response.text();
  let body = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = { error: text.slice(0, 300) };
  }
  return { ok: response.ok, status: response.status, body };
}

async function fetchPayment(paymentId) {
  const response = await fetch(`${PAY_BASE_URL}/api/v1/payments/${encodeURIComponent(paymentId)}`, {
    method: "GET",
    headers: gatewayHeaders(),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

function newOrderId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `ORD-${stamp}-${suffix}`;
}

async function handleCreateOrder(req, res) {
  if (!MERCHANT_ID || !MERCHANT_KEY) {
    return sendJson(res, 500, { error: "The shop has no payment credentials. Set MERCHANT_ID and MERCHANT_KEY in .env." });
  }

  let payload;
  try {
    payload = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message });
  }

  const name = String(payload.name ?? "").trim();
  const mobile = String(payload.mobile ?? "").replace(/\D/g, "");

  if (name.length < 2 || name.length > 60) {
    return sendJson(res, 400, { error: "Enter your name (at least 2 letters)." });
  }
  if (!/^\d{10}$/.test(mobile)) {
    return sendJson(res, 400, { error: "Enter a 10 digit mobile number." });
  }

  const orderId = newOrderId();
  let result;
  try {
    result = await createPayment(orderId, name, mobile);
  } catch (error) {
    return sendJson(res, 502, {
      error: `Could not reach the payment gateway (${error.message}). Try again in a minute.`,
    });
  }

  if (!result.ok) {
    const detail = result.body?.error || result.body?.message || "The payment gateway refused the order.";
    const busy = result.body?.code === "OBSERVERS_UNHEALTHY" || result.status === 503;
    return sendJson(res, 502, {
      error: busy
        ? "Payments are paused on the gateway right now: its UPI message observer is offline. Turn the observer back on, then try again."
        : detail,
      retryAfterSeconds: result.body?.retryAfterSeconds ?? null,
    });
  }

  const paymentId = pickPaymentId(result.body);
  const checkoutUrl = pickCheckoutUrl(result.body, paymentId);

  if (!checkoutUrl) {
    return sendJson(res, 502, {
      error: "The payment gateway did not return a checkout link.",
      gatewayResponse: result.body,
    });
  }

  orders.set(orderId, {
    orderId,
    paymentId,
    checkoutUrl,
    status: "pending",
    name,
    mobile,
    createdAt: Date.now(),
  });

  sendJson(res, 201, { orderId, checkoutUrl, amount: PRODUCT.price, currency: PRODUCT.currency });
}

async function handleOrderStatus(res, orderId) {
  const order = orders.get(orderId);
  if (!order) return sendJson(res, 404, { error: "Order not found." });

  if (order.status === "pending" && order.paymentId) {
    try {
      const body = await fetchPayment(order.paymentId);
      const status = pickStatus(body);
      if (status === "paid") {
        order.status = "paid";
        order.paidAt = Date.now();
      } else if (status === "failed") {
        order.status = "failed";
      }
    } catch {
      // Keep it pending on a network error and let the next poll try again.
    }
  }

  sendJson(res, 200, {
    orderId: order.orderId,
    status: order.status,
    checkoutUrl: order.checkoutUrl,
    amount: PRODUCT.price,
    currency: PRODUCT.currency,
  });
}

async function handleDownload(res, orderId) {
  const order = orders.get(orderId);
  if (!order) return sendJson(res, 404, { error: "Order not found." });
  if (order.status !== "paid") return sendJson(res, 402, { error: "This order is not paid yet." });

  let file;
  try {
    file = await readFile(PRODUCT.file);
  } catch {
    return sendJson(res, 500, { error: "The product file is missing on the server." });
  }

  res.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": file.length,
    "Content-Disposition": `attachment; filename="${PRODUCT.fileName}"`,
    "Cache-Control": "no-store",
  });
  res.end(file);
}

async function serveStatic(res, urlPath) {
  const clean = decodeURIComponent(urlPath.split("?")[0]);
  const relative = clean === "/" ? "index.html" : clean.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, relative);

  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    return sendJson(res, 403, { error: "Forbidden" });
  }

  try {
    const file = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "Content-Length": file.length,
      "Cache-Control": "no-cache",
    });
    res.end(file);
  } catch {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>404 - Page not found</h1><p><a href=\"/\">Go to the shop</a></p>");
  }
}

const server = createServer(async (req, res) => {
  const url = (req.url || "/").split("?")[0];
  try {
    if (req.method === "POST" && url === "/api/orders") return await handleCreateOrder(req, res);
    if (req.method === "GET" && /^\/api\/orders\/[^/]+$/.test(url)) {
      return await handleOrderStatus(res, decodeURIComponent(url.split("/").pop()));
    }
    if (req.method === "GET" && /^\/download\/[^/]+$/.test(url)) {
      return await handleDownload(res, decodeURIComponent(url.split("/").pop()));
    }
    if (req.method === "GET" || req.method === "HEAD") return await serveStatic(res, url);
    sendJson(res, 405, { error: "Method not allowed" });
  } catch (error) {
    sendJson(res, 500, { error: error.message });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Aradhya store is running at http://127.0.0.1:${PORT}`);
  console.log(`Product: ${PRODUCT.name} - ${PRODUCT.price} ${PRODUCT.currency}`);
});
