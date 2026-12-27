const express = require("express");
const sqlite3 = require("sqlite3").verbose();
const path = require("path");
const createAuth = require("./auth");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const TOTAL_SLOTS = 10;
const VALID_SLOTS = new Set(
  Array.from({ length: TOTAL_SLOTS }, (_, index) => `A${String(index + 1).padStart(2, "0")}`)
);
// Dùng object không có prototype để ngăn truy cập thuộc tính kế thừa như "toString"
const RATES = Object.assign(Object.create(null), {
  "Xe máy": 5000,
  "Ô tô": 20000
});
const PLATE_REGEX = /^[A-Z0-9.-]{4,15}$/;
const MAX_EXIT_TIME_DRIFT_MS = 5 * 60 * 1000;
const DB_PATH = path.join(__dirname, "parking.db");

let db = null;
let server = null;
let txQueue = Promise.resolve();

function createHttpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizePlate(value) {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

// Biển số: 4–15 ký tự, tối thiểu 4 chữ cái/chữ số, có cả chữ và số
function isValidPlate(plate) {
  const key = plateKey(plate);
  return PLATE_REGEX.test(plate) && key.length >= 4 && /[A-Z]/.test(key) && /\d/.test(key);
}

// Khóa so sánh: bỏ dấu "." và "-" để 30A-123.45 và 30A12345 được coi là cùng một xe
function plateKey(plate) {
  return plate.replace(/[.-]/g, "");
}

function calcHours(entryTime, exitTime) {
  const entryMs = new Date(entryTime).getTime();
  const exitMs = new Date(exitTime).getTime();
  if (Number.isNaN(entryMs) || Number.isNaN(exitMs)) {
    throw createHttpError(400, "Mốc thời gian không hợp lệ.");
  }
  return Math.max(1, Math.ceil((exitMs - entryMs) / 3600000));
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// Tuần tự hóa các giao dịch ghi để tránh lỗi chồng giao dịch trên kết nối SQLite duy nhất
function withTransaction(work) {
  const run = async () => {
    await dbRun("BEGIN IMMEDIATE");
    try {
      const result = await work();
      await dbRun("COMMIT");
      return result;
    } catch (err) {
      try {
        await dbRun("ROLLBACK");
      } catch (_rollbackErr) {
        // Bỏ qua lỗi rollback nếu SQLite đã tự hủy giao dịch
      }
      throw err;
    }
  };

  const resultPromise = txQueue.then(run, run);
  txQueue = resultPromise.catch(() => {});
  return resultPromise;
}

const auth = createAuth({ dbRun, dbGet });

function openDatabase() {
  return new Promise((resolve, reject) => {
    const instance = new sqlite3.Database(DB_PATH, (err) => {
      if (err) {
        reject(err);
      } else {
        console.log("Đã kết nối SQLite database (parking.db).");
        resolve(instance);
      }
    });
  });
}

async function initDatabase() {
  db = await openDatabase();
  await dbRun("PRAGMA busy_timeout = 5000");
  await dbRun("PRAGMA journal_mode = WAL");
  await dbRun(`
    CREATE TABLE IF NOT EXISTS active_vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate TEXT NOT NULL,
      type TEXT NOT NULL,
      slot TEXT NOT NULL UNIQUE,
      entryTime TEXT NOT NULL
    )
  `);
  await dbRun(`
    CREATE TABLE IF NOT EXISTS history_vehicles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plate TEXT NOT NULL,
      type TEXT NOT NULL,
      slot TEXT NOT NULL,
      entryTime TEXT NOT NULL,
      exitTime TEXT NOT NULL,
      hours INTEGER NOT NULL,
      fee INTEGER NOT NULL
    )
  `);
  await auth.initUsers();
}

app.use(express.json());
// Bắt lỗi JSON sai cú pháp từ phía client và trả về 400 dạng JSON
app.use((err, _req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
    return res.status(400).json({ error: "Dữ liệu JSON không hợp lệ." });
  }
  return next(err);
});
app.use(express.static(path.join(__dirname, "public")));

// Đăng nhập, đăng xuất, thông tin phiên
app.post("/api/login", auth.login);
app.post("/api/logout", auth.logout);
// Mọi API phía dưới đều yêu cầu đã đăng nhập
app.use("/api", auth.requireLogin);
app.get("/api/me", (req, res) => res.json(req.user));

// 1. Lấy toàn bộ dữ liệu để hiển thị
app.get("/api/state", async (_req, res, next) => {
  try {
    const active = await dbAll("SELECT * FROM active_vehicles ORDER BY id ASC");
    const history = await dbAll("SELECT * FROM history_vehicles ORDER BY id ASC");
    res.json({ active, history, config: { totalSlots: TOTAL_SLOTS, rates: RATES } });
  } catch (err) {
    next(err);
  }
});

// 2. Ghi nhận xe vào bãi
app.post("/api/vehicles/entry", async (req, res, next) => {
  try {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return res.status(400).json({ error: "Dữ liệu gửi lên không hợp lệ." });
    }
    if (
      typeof body.plate !== "string" ||
      typeof body.type !== "string" ||
      typeof body.slot !== "string"
    ) {
      return res.status(400).json({ error: "Thiếu hoặc sai kiểu dữ liệu xe vào." });
    }

    const plate = normalizePlate(body.plate);
    const type = body.type.trim();
    const slot = body.slot.trim().toUpperCase();

    if (!isValidPlate(plate)) {
      return res.status(400).json({
        error: "Biển số không hợp lệ (cần 4–15 ký tự, có cả chữ và số)."
      });
    }
    if (!RATES[type]) {
      return res.status(400).json({ error: "Loại phương tiện không hợp lệ." });
    }
    if (!VALID_SLOTS.has(slot)) {
      return res.status(400).json({ error: "Vị trí đỗ không hợp lệ (chỉ hỗ trợ A01–A10)." });
    }

    const entryTime = new Date().toISOString();

    const created = await withTransaction(async () => {
      const slotTaken = await dbGet("SELECT id FROM active_vehicles WHERE slot = ?", [slot]);
      if (slotTaken) {
        throw createHttpError(409, "Vị trí này đã có xe đang đỗ.");
      }

      const activeVehicles = await dbAll("SELECT plate FROM active_vehicles");
      const targetKey = plateKey(plate);
      const duplicatePlate = activeVehicles.some(
        (vehicle) => plateKey(String(vehicle.plate)) === targetKey
      );
      if (duplicatePlate) {
        throw createHttpError(409, "Biển số này đang có trong bãi.");
      }

      const inserted = await dbRun(
        "INSERT INTO active_vehicles (plate, type, slot, entryTime) VALUES (?, ?, ?, ?)",
        [plate, type, slot, entryTime]
      );
      return { id: inserted.lastID, plate, type, slot, entryTime };
    });

    res.status(201).json(created);
  } catch (err) {
    if (err && err.code === "SQLITE_CONSTRAINT") {
      return res.status(409).json({ error: "Vị trí đã có xe hoặc dữ liệu bị trùng." });
    }
    next(err);
  }
});

// 3. Xử lý xe ra và tính phí (giao dịch nguyên tử ACID)
app.post("/api/vehicles/exit/:id", async (req, res, next) => {
  try {
    const rawId = String(req.params.id || "").trim();
    const id = /^\d+$/.test(rawId) ? Number(rawId) : NaN;
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ error: "Mã phương tiện không hợp lệ." });
    }

    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    let requestedExitMs = null;

    if (body.exitTime !== undefined && body.exitTime !== null && body.exitTime !== "") {
      if (typeof body.exitTime !== "string") {
        return res.status(400).json({ error: "Thời gian ra không hợp lệ." });
      }
      const parsedMs = new Date(body.exitTime).getTime();
      if (Number.isNaN(parsedMs)) {
        return res.status(400).json({ error: "Thời gian ra không đúng định dạng." });
      }
      requestedExitMs = parsedMs;
    }

    const result = await withTransaction(async () => {
      const vehicle = await dbGet("SELECT * FROM active_vehicles WHERE id = ?", [id]);
      if (!vehicle) {
        throw createHttpError(404, "Không tìm thấy xe trong bãi.");
      }

      const rate = RATES[vehicle.type];
      if (!rate) {
        throw createHttpError(500, "Loại phương tiện lưu trong cơ sở dữ liệu không hợp lệ.");
      }

      const entryMs = new Date(vehicle.entryTime).getTime();
      if (Number.isNaN(entryMs)) {
        throw createHttpError(500, "Thời gian vào lưu trong cơ sở dữ liệu không hợp lệ.");
      }

      const nowMs = Date.now();
      // Chỉ nhận giờ ra từ client nếu không ở tương lai và lệch tối đa 5 phút, ngược lại dùng giờ máy chủ
      const driftMs = requestedExitMs === null ? -1 : nowMs - requestedExitMs;
      const exitMs = Math.max(
        entryMs,
        driftMs >= 0 && driftMs <= MAX_EXIT_TIME_DRIFT_MS ? requestedExitMs : nowMs
      );

      const exitTime = new Date(exitMs).toISOString();
      const hours = calcHours(vehicle.entryTime, exitTime);
      const fee = hours * rate;

      const deleted = await dbRun("DELETE FROM active_vehicles WHERE id = ?", [id]);
      if (deleted.changes !== 1) {
        throw createHttpError(404, "Xe đã được xử lý rời bãi trước đó.");
      }

      const inserted = await dbRun(
        `INSERT INTO history_vehicles (plate, type, slot, entryTime, exitTime, hours, fee)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [vehicle.plate, vehicle.type, vehicle.slot, vehicle.entryTime, exitTime, hours, fee]
      );

      return { ...vehicle, historyId: inserted.lastID, exitTime, hours, fee };
    });

    res.json(result);
  } catch (err) {
    next(err);
  }
});

// 4. Xóa toàn bộ lịch sử
app.delete("/api/history", auth.requireManager, async (_req, res, next) => {
  try {
    await withTransaction(async () => {
      await dbRun("DELETE FROM history_vehicles");
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 5. Đặt lại toàn bộ dữ liệu
app.post("/api/reset", auth.requireManager, async (_req, res, next) => {
  try {
    await withTransaction(async () => {
      await dbRun("DELETE FROM active_vehicles");
      await dbRun("DELETE FROM history_vehicles");
    });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Fallback 404 JSON cho các đường dẫn API không tồn tại
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Không tìm thấy đường dẫn API." });
});

// Global error handler trả về JSON thống nhất
app.use((err, _req, res, _next) => {
  const status = err && Number.isInteger(err.status) ? err.status : 500;
  if (status >= 500) {
    console.error("Lỗi máy chủ:", err);
  }
  res.status(status).json({
    error: status >= 500 ? "Lỗi hệ thống nội bộ." : err.message || "Yêu cầu không hợp lệ."
  });
});

function shutdown(signal) {
  console.log(`\nĐang dừng máy chủ (${signal})...`);
  const closeDb = () => {
    if (!db) {
      process.exit(0);
      return;
    }
    db.close((err) => {
      if (err) {
        console.error("Lỗi khi đóng SQLite database:", err.message);
        process.exit(1);
      }
      process.exit(0);
    });
  };

  if (server) {
    server.close(closeDb);
  } else {
    closeDb();
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

initDatabase()
  .then(() => {
    server = app.listen(PORT, () => {
      console.log(`Server đang chạy tại: http://localhost:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("Không thể khởi tạo SQLite database:", err.message);
    process.exit(1);
  });
