// Số chỗ và đơn giá do server cung cấp qua GET /api/state
let TOTAL_SLOTS = 0;
let RATES = Object.create(null);

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

let state = { active: [], history: [] };
let selectedExitId = null;
let selectedExitTime = null; // thời điểm xe ra, chốt khi mở modal để phí xem trước = phí ghi nhận
let selectedSlotId = null;
let lastFocusedElement = null;
let toastTimer = null;
let isSubmittingEntry = false;
let isConfirmingExit = false;
let isResetting = false;
let isClearingHistory = false;
let isLoggingIn = false;

const SLOT_PLACEHOLDER = "<h3>Thông tin vị trí</h3><p>Chọn một vị trí trên sơ đồ để xem chi tiết.</p>";

function setConnectionStatus(isOnline) {
  const dot = $("#status-dot");
  const label = $("#connection-status");
  if (dot) dot.classList.toggle("offline", !isOnline);
  if (label) {
    label.textContent = isOnline
      ? "Hệ thống đang kết nối SQLite"
      : "Mất kết nối máy chủ SQLite";
  }
}

async function parseJsonSafe(res) {
  try {
    return await res.json();
  } catch (_err) {
    return {};
  }
}

// Hiện màn hình đăng nhập và xóa dữ liệu đang hiển thị
function showLogin() {
  state = { active: [], history: [] };
  selectedSlotId = null;
  selectedExitId = null;
  selectedExitTime = null;
  lastFocusedElement = null;
  $("#slot-detail").innerHTML = SLOT_PLACEHOLDER;
  $("#exit-modal").classList.add("hidden");
  $("#user-label").textContent = "";
  $$(".manager-only").forEach(el => el.classList.add("hidden"));
  renderAll();
  $("#login-screen").classList.remove("hidden");
  $("#login-username").focus();
}

async function enterApp(user) {
  const isManager = user.role === "manager";
  $("#user-label").textContent = `${user.username} (${isManager ? "Quản lý" : "Nhân viên"})`;
  const welcomeTitle = $("#welcome-title");
  if (welcomeTitle) {
    welcomeTitle.textContent = isManager ? "Xin chào, quản lý!" : "Xin chào, nhân viên!";
  }
  $$(".manager-only").forEach(el => el.classList.toggle("hidden", !isManager));
  $("#login-screen").classList.add("hidden");
  switchView("dashboard");
  await loadStateFromServer();
}

async function handleLogin(event) {
  event.preventDefault();
  if (isLoggingIn) return;
  const message = $("#login-message");
  const submitButton = $("#login-submit");
  message.textContent = "";
  isLoggingIn = true;
  if (submitButton) submitButton.disabled = true;
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: $("#login-username").value, password: $("#login-password").value })
    });
    const data = await parseJsonSafe(res);
    $("#login-password").value = "";
    if (!res.ok) {
      message.textContent = data.error || "Không thể đăng nhập.";
      return;
    }
    $("#login-form").reset();
    await enterApp(data);
  } catch (error) {
    console.error(error);
    message.textContent = "Không thể kết nối tới máy chủ.";
  } finally {
    isLoggingIn = false;
    if (submitButton) submitButton.disabled = false;
  }
}

async function logout() {
  try {
    await fetch("/api/logout", { method: "POST" });
    $("#entry-form").reset();
    clearEntryMessage();
    showLogin();
  } catch (error) {
    console.error(error);
    showToast("Không thể đăng xuất, hãy kiểm tra kết nối.");
  }
}

async function loadStateFromServer() {
  try {
    const res = await fetch("/api/state");
    if (res.status === 401) return showLogin();
    if (!res.ok) throw new Error("Không thể tải dữ liệu từ server.");
    const data = await parseJsonSafe(res);
    if (data.config) {
      TOTAL_SLOTS = Number(data.config.totalSlots) || 0;
      RATES = Object.assign(Object.create(null), data.config.rates);
      $$(".total-slots").forEach(el => { el.textContent = TOTAL_SLOTS; });
      $$("[data-rate]").forEach(el => { el.textContent = `${formatMoney(RATES[el.dataset.rate])} / giờ`; });
    }
    state = {
      active: Array.isArray(data.active) ? data.active : [],
      history: Array.isArray(data.history) ? data.history : []
    };
    setConnectionStatus(true);
    renderAll();
  } catch (error) {
    console.error("Lỗi tải dữ liệu:", error);
    setConnectionStatus(false);
    showToast("Không thể kết nối tới máy chủ. Hãy kiểm tra lại lệnh npm start.");
  }
}

function calcHours(entryTime, exitTime) {
  const entryMs = new Date(entryTime).getTime();
  const exitMs = new Date(exitTime).getTime();
  if (Number.isNaN(entryMs) || Number.isNaN(exitMs)) return 1;
  return Math.max(1, Math.ceil((exitMs - entryMs) / 3600000));
}

function formatMoney(amount) {
  const numeric = Number(amount);
  return new Intl.NumberFormat("vi-VN").format(Number.isFinite(numeric) ? numeric : 0) + " ₫";
}

function formatDate(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("vi-VN", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  });
}

function getSlotStatus(slotId) {
  return state.active.find(vehicle => vehicle.slot === slotId) || null;
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("show"), 2400);
}

function renderStats() {
  const occupied = state.active.length;
  const available = Math.max(0, TOTAL_SLOTS - occupied);
  const today = new Date().toDateString();
  const revenue = state.history
    .filter(item => {
      const exitDate = new Date(item.exitTime);
      return !Number.isNaN(exitDate.getTime()) && exitDate.toDateString() === today;
    })
    .reduce((sum, item) => sum + (Number(item.fee) || 0), 0);

  $("#stat-total").textContent = TOTAL_SLOTS;
  $("#stat-available").textContent = available;
  $("#stat-occupied").textContent = occupied;
  $("#stat-revenue").textContent = formatMoney(revenue);
}

function renderSlots() {
  const grid = $("#parking-grid");
  const mini = $("#dashboard-slots");
  grid.innerHTML = "";
  mini.innerHTML = "";

  for (let number = 1; number <= TOTAL_SLOTS; number++) {
    const slotId = `A${String(number).padStart(2, "0")}`;
    const vehicle = getSlotStatus(slotId);
    const button = document.createElement("button");
    button.type = "button";
    button.className = `parking-slot ${vehicle ? "occupied" : ""}`;
    button.innerHTML = `<span class="car-icon">${vehicle ? "🚗" : "＋"}</span><strong>${escapeHTML(slotId)}</strong><small>${vehicle ? "Đang sử dụng" : "Còn trống"}</small>`;
    button.addEventListener("click", () => showSlotDetail(slotId));
    grid.appendChild(button);

    const miniSlot = document.createElement("div");
    miniSlot.className = `mini-slot ${vehicle ? "occupied" : ""}`;
    miniSlot.textContent = slotId;
    mini.appendChild(miniSlot);
  }

  const slotSelect = $("#slot-input");
  const previous = slotSelect.value;
  slotSelect.innerHTML = "";
  for (let number = 1; number <= TOTAL_SLOTS; number++) {
    const slotId = `A${String(number).padStart(2, "0")}`;
    if (!getSlotStatus(slotId)) {
      const option = document.createElement("option");
      option.value = slotId;
      option.textContent = slotId;
      slotSelect.appendChild(option);
    }
  }
  if ([...slotSelect.options].some(option => option.value === previous)) {
    slotSelect.value = previous;
  }
  if (!slotSelect.options.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Bãi xe đã đầy";
    slotSelect.appendChild(option);
  }
}

function showSlotDetail(slotId) {
  selectedSlotId = slotId;
  const vehicle = getSlotStatus(slotId);
  const detail = $("#slot-detail");
  if (vehicle) {
    detail.innerHTML = `<h3>Vị trí ${escapeHTML(slotId)} · <span class="tag occupied">Đang sử dụng</span></h3><p>Biển số: <strong>${escapeHTML(vehicle.plate)}</strong> · Loại xe: ${escapeHTML(vehicle.type)} · Giờ vào: ${formatDate(vehicle.entryTime)}</p>`;
  } else {
    detail.innerHTML = `<h3>Vị trí ${escapeHTML(slotId)} · <span class="tag">Còn trống</span></h3><p>Vị trí này hiện có thể tiếp nhận phương tiện mới.</p>`;
  }
}

function renderActiveVehicles() {
  const tbody = $("#active-vehicles");
  tbody.innerHTML = "";
  $("#active-count-label").textContent = `${state.active.length} phương tiện`;
  $("#active-empty").classList.toggle("hidden", state.active.length > 0);

  state.active.forEach(vehicle => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td class="plate">${escapeHTML(vehicle.plate)}</td>
      <td>${escapeHTML(vehicle.type)}</td>
      <td>${escapeHTML(vehicle.slot)}</td>
      <td>${formatDate(vehicle.entryTime)}</td>
      <td><button class="table-action" type="button" data-exit-id="${Number(vehicle.id)}">Xe ra / Tính phí</button></td>`;
    tbody.appendChild(row);
  });
}

function renderHistory() {
  const tbody = $("#history-rows");
  tbody.innerHTML = "";
  $("#history-count-label").textContent = `${state.history.length} lượt gửi`;
  $("#history-empty").classList.toggle("hidden", state.history.length > 0);

  [...state.history].reverse().forEach(item => {
    const row = document.createElement("tr");
    row.innerHTML = `
      <td class="plate">${escapeHTML(item.plate)}</td>
      <td>${escapeHTML(item.type)}</td>
      <td>${escapeHTML(item.slot)}</td>
      <td>${formatDate(item.entryTime)}</td>
      <td>${formatDate(item.exitTime)}</td>
      <td>${Number(item.hours) || 1} giờ</td>
      <td><strong>${formatMoney(item.fee)}</strong></td>`;
    tbody.appendChild(row);
  });
}

function renderRecentActivity() {
  const container = $("#recent-activity");
  container.innerHTML = "";
  const items = [
    ...state.active.map(item => ({ ...item, eventType: "Xe vào bãi", eventTime: item.entryTime })),
    ...state.history.map(item => ({ ...item, eventType: "Xe rời bãi", eventTime: item.exitTime }))
  ].sort((a, b) => new Date(b.eventTime) - new Date(a.eventTime)).slice(0, 5);

  if (!items.length) {
    container.innerHTML = '<div class="empty-state">Chưa có hoạt động. Hãy thử ghi nhận một xe vào bãi.</div>';
    return;
  }
  items.forEach(item => {
    const element = document.createElement("div");
    element.className = "activity-item";
    element.innerHTML = `<div class="activity-icon">${item.eventType === "Xe vào bãi" ? "↘" : "↗"}</div><div><strong>${escapeHTML(item.eventType)} · ${escapeHTML(item.plate)}</strong><small>${escapeHTML(item.slot)} · ${formatDate(item.eventTime)}</small></div>`;
    container.appendChild(element);
  });
}

function renderAll() {
  renderStats();
  renderSlots();
  renderActiveVehicles();
  renderHistory();
  renderRecentActivity();
  if (selectedSlotId) showSlotDetail(selectedSlotId);
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function normalizePlate(value) {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

// Khóa so sánh: bỏ dấu "." và "-" để 30A-123.45 và 30A12345 được coi là cùng một xe
function plateKey(plate) {
  return plate.replace(/[.-]/g, "");
}

function isValidPlate(plate) {
  const key = plateKey(plate);
  return /^[A-Z0-9.-]{4,15}$/.test(plate) && key.length >= 4 && /[A-Z]/.test(key) && /\d/.test(key);
}

function clearEntryMessage() {
  const message = $("#entry-message");
  if (!message) return;
  message.textContent = "";
  message.classList.remove("success");
}

async function handleEntry(event) {
  event.preventDefault();
  if (isSubmittingEntry) return;

  const plate = normalizePlate($("#plate-input").value);
  const type = $("#type-input").value;
  const slot = $("#slot-input").value;
  const submitButton = $("#entry-submit");
  const message = $("#entry-message");
  clearEntryMessage();

  if (!plate) {
    message.textContent = "Vui lòng nhập biển số xe.";
    return;
  }
  if (!isValidPlate(plate)) {
    message.textContent = "Biển số không hợp lệ (cần 4–15 ký tự, có cả chữ và số).";
    return;
  }
  if (state.active.some(vehicle => plateKey(vehicle.plate) === plateKey(plate))) {
    message.textContent = "Biển số này đang có trong bãi.";
    return;
  }
  if (!slot) {
    message.textContent = "Bãi xe hiện đã đầy, không còn vị trí trống.";
    return;
  }
  if (getSlotStatus(slot)) {
    message.textContent = "Vị trí không hợp lệ hoặc đã được sử dụng.";
    return;
  }

  isSubmittingEntry = true;
  if (submitButton) submitButton.disabled = true;

  try {
    const res = await fetch("/api/vehicles/entry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plate, type, slot })
    });
    if (res.status === 401) return showLogin();
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      message.textContent = data.error || "Không thể ghi nhận xe vào bãi.";
      if (res.status === 409) {
        await loadStateFromServer();
      }
      return;
    }

    $("#entry-form").reset();
    await loadStateFromServer();
    message.classList.add("success");
    message.textContent = "Đã ghi nhận xe vào bãi thành công.";
    showToast(`Đã ghi nhận xe ${plate} tại ${slot}.`);
  } catch (error) {
    console.error("Lỗi ghi nhận xe:", error);
    setConnectionStatus(false);
    message.textContent = "Không thể kết nối tới máy chủ.";
  } finally {
    isSubmittingEntry = false;
    if (submitButton) submitButton.disabled = false;
  }
}

function openExitModal(vehicleId) {
  const vehicle = state.active.find(item => item.id === Number(vehicleId));
  if (!vehicle) return;
  const rate = RATES[vehicle.type];
  if (!rate) return;

  selectedExitId = vehicle.id;
  selectedExitTime = new Date().toISOString();
  const hours = calcHours(vehicle.entryTime, selectedExitTime);
  const fee = hours * rate;
  $("#exit-summary").innerHTML = `
    <strong>Biển số:</strong> ${escapeHTML(vehicle.plate)}<br>
    <strong>Loại xe:</strong> ${escapeHTML(vehicle.type)}<br>
    <strong>Vị trí:</strong> ${escapeHTML(vehicle.slot)}<br>
    <strong>Thời gian vào:</strong> ${formatDate(vehicle.entryTime)}<br>
    <strong>Thời gian ra:</strong> ${formatDate(selectedExitTime)}<br>
    <strong>Thời gian tính phí:</strong> ${hours} giờ<br>
    <strong>Phí dự kiến:</strong> <strong>${formatMoney(fee)}</strong>`;
  lastFocusedElement = document.activeElement;
  $("#exit-modal").classList.remove("hidden");
  $("#confirm-exit").focus();
}

function closeExitModal() {
  if (isConfirmingExit) return;
  selectedExitId = null;
  selectedExitTime = null;
  $("#exit-modal").classList.add("hidden");
  if (lastFocusedElement && document.contains(lastFocusedElement)) lastFocusedElement.focus();
  lastFocusedElement = null;
}

function isModalOpen() {
  return !$("#exit-modal").classList.contains("hidden");
}

function handleModalKeydown(event) {
  if (!isModalOpen()) return;
  if (event.key === "Escape") {
    closeExitModal();
    return;
  }
  if (event.key === "Tab") {
    const focusable = [...$("#exit-modal").querySelectorAll("button:not(:disabled)")];
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

async function confirmExit() {
  if (!selectedExitId || isConfirmingExit) return;
  const exitId = selectedExitId;
  const exitTime = selectedExitTime || new Date().toISOString();
  const confirmButton = $("#confirm-exit");
  const cancelButton = $("#cancel-exit");
  const closeButton = $("#close-modal");

  isConfirmingExit = true;
  if (confirmButton) confirmButton.disabled = true;
  if (cancelButton) cancelButton.disabled = true;
  if (closeButton) closeButton.disabled = true;

  try {
    const res = await fetch(`/api/vehicles/exit/${exitId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exitTime })
    });
    if (res.status === 401) {
      isConfirmingExit = false;
      return showLogin();
    }
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      showToast(data.error || "Không thể xử lý xe rời bãi.");
      if (res.status === 404) {
        isConfirmingExit = false;
        closeExitModal();
        await loadStateFromServer();
      }
      return;
    }

    isConfirmingExit = false;
    closeExitModal();
    await loadStateFromServer();
    showToast(`Xe ${data.plate} đã ra bãi. Phí: ${formatMoney(data.fee)}.`);
  } catch (error) {
    console.error("Lỗi xử lý xe ra:", error);
    setConnectionStatus(false);
    showToast("Không thể kết nối tới máy chủ.");
  } finally {
    isConfirmingExit = false;
    if (confirmButton) confirmButton.disabled = false;
    if (cancelButton) cancelButton.disabled = false;
    if (closeButton) closeButton.disabled = false;
  }
}

function switchView(viewName) {
  $$(".view").forEach(view => view.classList.toggle("active", view.id === `view-${viewName}`));
  $$(".nav-link").forEach(button => button.classList.toggle("active", button.dataset.view === viewName));
  const titles = { dashboard: "Tổng quan", parking: "Sơ đồ bãi xe", vehicles: "Quản lý xe", history: "Lịch sử gửi xe" };
  $("#page-title").textContent = titles[viewName] || "Tổng quan";
}

async function resetDemo() {
  if (isResetting) return;
  if (!confirm("Bạn có chắc muốn xóa toàn bộ dữ liệu xe đang gửi và lịch sử?")) return;
  const resetButton = $("#reset-demo");
  isResetting = true;
  if (resetButton) resetButton.disabled = true;

  try {
    const res = await fetch("/api/reset", { method: "POST" });
    if (res.status === 401) return showLogin();
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      showToast(data.error || "Không thể đặt lại dữ liệu trên máy chủ.");
      return;
    }
    selectedSlotId = null;
    $("#slot-detail").innerHTML = SLOT_PLACEHOLDER;
    $("#entry-form").reset();
    clearEntryMessage();
    await loadStateFromServer();
    showToast("Đã xóa toàn bộ dữ liệu hiện tại.");
  } catch (error) {
    console.error(error);
    setConnectionStatus(false);
    showToast("Không thể kết nối tới máy chủ.");
  } finally {
    isResetting = false;
    if (resetButton) resetButton.disabled = false;
  }
}

async function clearHistory() {
  if (isClearingHistory) return;
  if (!confirm("Bạn có chắc muốn xóa toàn bộ lịch sử gửi xe?")) return;
  const clearButton = $("#clear-history");
  isClearingHistory = true;
  if (clearButton) clearButton.disabled = true;

  try {
    const res = await fetch("/api/history", { method: "DELETE" });
    if (res.status === 401) return showLogin();
    const data = await parseJsonSafe(res);
    if (!res.ok) {
      showToast(data.error || "Không thể xóa lịch sử trên máy chủ.");
      return;
    }
    await loadStateFromServer();
    showToast("Đã xóa lịch sử.");
  } catch (error) {
    console.error(error);
    setConnectionStatus(false);
    showToast("Không thể kết nối tới máy chủ.");
  } finally {
    isClearingHistory = false;
    if (clearButton) clearButton.disabled = false;
  }
}

function initialize() {
  $("#today-label").textContent = new Date().toLocaleDateString("vi-VN", {
    weekday: "long", day: "2-digit", month: "long", year: "numeric"
  });
  $$(".nav-link").forEach(button => button.addEventListener("click", () => switchView(button.dataset.view)));
  $$("[data-go]").forEach(button => button.addEventListener("click", () => switchView(button.dataset.go)));
  $("#entry-form").addEventListener("submit", handleEntry);
  $("#plate-input").addEventListener("input", clearEntryMessage);
  $("#type-input").addEventListener("change", clearEntryMessage);
  $("#slot-input").addEventListener("change", clearEntryMessage);
  $("#active-vehicles").addEventListener("click", event => {
    const button = event.target.closest("[data-exit-id]");
    if (button) openExitModal(button.dataset.exitId);
  });
  $("#confirm-exit").addEventListener("click", confirmExit);
  $("#close-modal").addEventListener("click", closeExitModal);
  $("#cancel-exit").addEventListener("click", closeExitModal);
  $("#exit-modal").addEventListener("click", event => {
    if (event.target.id === "exit-modal") closeExitModal();
  });
  document.addEventListener("keydown", handleModalKeydown);
  $("#reset-demo").addEventListener("click", resetDemo);
  $("#clear-history").addEventListener("click", clearHistory);

  $("#login-form").addEventListener("submit", handleLogin);
  $("#logout").addEventListener("click", logout);

  // Còn phiên đăng nhập thì vào thẳng ứng dụng
  fetch("/api/me")
    .then(res => (res.ok ? res.json().then(enterApp) : showLogin()))
    .catch(() => {
      setConnectionStatus(false);
      const loginMessage = $("#login-message");
      if (loginMessage) {
        loginMessage.textContent = "Không thể kết nối tới máy chủ. Hãy kiểm tra lại lệnh npm start.";
      }
    });
}

document.addEventListener("DOMContentLoaded", initialize);
