// Flow: add to cart -> pay Rs.10 with UPI -> poll the gateway until the order is paid.
const addBtn = document.getElementById("add-btn");
const removeBtn = document.getElementById("remove-btn");
const cartBox = document.getElementById("cart");
const form = document.getElementById("buy-form");
const payBtn = document.getElementById("pay-btn");
const btnLabel = payBtn.querySelector(".btn-label");
const statusBox = document.getElementById("status");
const thanksBox = document.getElementById("thanks");
const thanksOrder = document.getElementById("thanks-order");
const thanksDl = document.getElementById("thanks-dl");
const thanksBack = document.getElementById("thanks-back");
const shopCard = document.querySelector(".card");
const stepsBox = document.getElementById("steps");

const ORDER_KEY = "aradhya_last_order";
const CART_KEY = "aradhya_cart";
let pollTimer = null;

function showStatus(kind, html) {
  statusBox.hidden = false;
  statusBox.className = "status " + kind;
  statusBox.innerHTML = html;
}

function setBusy(busy, text) {
  payBtn.disabled = busy;
  btnLabel.textContent = text;
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

// Paid: swap the shop for a thank you screen with the download.
function showThanks(order) {
  thanksBox.hidden = false;
  shopCard.hidden = true;
  if (stepsBox) stepsBox.hidden = true;
  cartBox.hidden = true;
  statusBox.hidden = true;
  thanksOrder.textContent = order.orderId;
  thanksDl.href = "/download/" + encodeURIComponent(order.paymentId);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function hideThanks() {
  thanksBox.hidden = true;
  shopCard.hidden = false;
  if (stepsBox) stepsBox.hidden = false;
}

function openCart(scroll) {
  cartBox.hidden = false;
  addBtn.textContent = "In cart - 1 item";
  addBtn.disabled = true;
  localStorage.setItem(CART_KEY, "1");
  if (scroll) cartBox.scrollIntoView({ behavior: "smooth", block: "center" });
}

function clearCart() {
  cartBox.hidden = true;
  addBtn.textContent = "Add to cart";
  addBtn.disabled = false;
  localStorage.removeItem(CART_KEY);
  statusBox.hidden = true;
  stopPolling();
  setBusy(false, "Pay Rs.10 with UPI");
}

function startPolling(order) {
  stopPolling();
  let ticks = 0;

  const check = async () => {
    ticks += 1;
    if (ticks > 150) {
      stopPolling();
      showStatus("bad", "We did not see the payment. If money went out, keep this order number and contact us: <strong>" + order.orderId + "</strong>");
      return;
    }

    try {
      const res = await fetch("/api/orders/" + encodeURIComponent(order.paymentId));
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Status check failed");

      if (data.status === "paid") {
        stopPolling();
        localStorage.removeItem(ORDER_KEY);
        localStorage.removeItem(CART_KEY);
        setBusy(false, "Paid - order complete");
        showThanks(order);
      } else if (data.status === "failed") {
        stopPolling();
        setBusy(false, "Pay Rs.10 with UPI");
        showStatus("bad", "The payment failed or the checkout expired. You can try again.");
      }
    } catch (error) {
      // A failed poll is not fatal. The next tick tries again.
    }
  };

  check();
  pollTimer = setInterval(check, 4000);
}

async function createOrder(name, mobile) {
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mobile }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Could not start the payment.");
  return data;
}

addBtn.addEventListener("click", () => openCart(true));
removeBtn.addEventListener("click", clearCart);
thanksBack.addEventListener("click", (event) => {
  event.preventDefault();
  hideThanks();
  clearCart();
  window.scrollTo({ top: 0, behavior: "smooth" });
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const name = form.name.value.trim();
  const mobile = form.mobile.value.replace(/\D/g, "");

  if (name.length < 2) return showStatus("bad", "Enter your name.");
  if (mobile.length !== 10) return showStatus("bad", "Enter a 10 digit mobile number.");

  setBusy(true, "Opening UPI checkout...");
  showStatus("info", "Creating your payment order...");

  try {
    const order = await createOrder(name, mobile);
    const saved = { orderId: order.orderId, paymentId: order.paymentId };
    localStorage.setItem(ORDER_KEY, JSON.stringify(saved));

    window.open(order.checkoutUrl, "aradhya_checkout", "noopener");

    showStatus(
      "info",
      "Order <strong>" + order.orderId + "</strong> is open in a new tab. Pay Rs.10 there.<br />" +
        'No new tab? <a href="' + order.checkoutUrl + '" target="_blank" rel="noopener">Open the UPI checkout</a>.<br />' +
        "This page checks the payment every few seconds."
    );
    setBusy(true, "Waiting for payment...");
    startPolling(saved);
  } catch (error) {
    setBusy(false, "Pay Rs.10 with UPI");
    showStatus("bad", error.message);
  }
});

// Restore the cart and any open order after a reload.
if (localStorage.getItem(CART_KEY)) openCart(false);

try {
  const lastOrder = JSON.parse(localStorage.getItem(ORDER_KEY) || "null");
  if (lastOrder && lastOrder.paymentId) {
    openCart(false);
    showStatus("info", "Checking your last order <strong>" + lastOrder.orderId + "</strong>...");
    setBusy(true, "Waiting for payment...");
    startPolling(lastOrder);
  }
} catch {
  localStorage.removeItem(ORDER_KEY);
}
