// Buy flow: create the order on our server, open the UPI checkout tab, then poll the status.
const form = document.getElementById("buy-form");
const payBtn = document.getElementById("pay-btn");
const btnLabel = payBtn.querySelector(".btn-label");
const statusBox = document.getElementById("status");

const STORAGE_KEY = "aradhya_last_order";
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

function startPolling(orderId) {
  stopPolling();
  let ticks = 0;

  const check = async () => {
    ticks += 1;
    if (ticks > 150) {
      stopPolling();
      showStatus("bad", "We did not see the payment. If money went out, keep this order number and contact us: <strong>" + orderId + "</strong>");
      return;
    }

    try {
      const res = await fetch("/api/orders/" + encodeURIComponent(orderId));
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Status check failed");

      if (data.status === "paid") {
        stopPolling();
        localStorage.removeItem(STORAGE_KEY);
        setBusy(false, "Paid - order complete");
        showStatus(
          "ok",
          "Payment received. Order <strong>" + data.orderId + "</strong> is paid.<br />" +
            '<a class="dl" href="/download/' + encodeURIComponent(data.orderId) + '">Download your wallpaper</a>'
        );
      } else if (data.status === "failed") {
        stopPolling();
        setBusy(false, "Try again");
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
    localStorage.setItem(STORAGE_KEY, order.orderId);

    window.open(order.checkoutUrl, "aradhya_checkout", "noopener");

    showStatus(
      "info",
      "Order <strong>" + order.orderId + "</strong> is open in a new tab. Pay Rs.10 there.<br />" +
        'No new tab? <a href="' + order.checkoutUrl + '" target="_blank" rel="noopener">Open the UPI checkout</a>.<br />' +
        "This page checks the payment every few seconds."
    );
    setBusy(true, "Waiting for payment...");
    startPolling(order.orderId);
  } catch (error) {
    setBusy(false, "Pay Rs.10 by UPI");
    showStatus("bad", error.message);
  }
});

// If the customer paid earlier and comes back, pick the order up again.
const lastOrder = localStorage.getItem(STORAGE_KEY);
if (lastOrder) {
  showStatus("info", "Checking your last order <strong>" + lastOrder + "</strong>...");
  setBusy(true, "Waiting for payment...");
  startPolling(lastOrder);
}
