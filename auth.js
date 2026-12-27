// Đăng nhập và phân quyền: mật khẩu băm bằng scrypt, phiên lưu trong bộ nhớ máy chủ
const crypto = require("crypto");

const SESSION_MS = 8 * 60 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 60 * 1000;
const ACCOUNTS = [
  { username: "quanly", role: "manager", env: "MANAGER_PASSWORD" },
  { username: "nhanvien", role: "staff", env: "STAFF_PASSWORD" }
];

const hashPassword = (password, salt) => crypto.scryptSync(password, salt, 64).toString("hex");

module.exports = function createAuth({ dbRun, dbGet }) {
  const sessions = new Map();
  const fails = new Map();

  async function initUsers() {
    await dbRun(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('manager', 'staff')),
        salt TEXT NOT NULL,
        passwordHash TEXT NOT NULL
      )
    `);
    for (const account of ACCOUNTS) {
      const existing = await dbGet("SELECT id FROM users WHERE username = ?", [account.username]);
      const fromEnv = process.env[account.env];
      if (existing && !fromEnv) continue;
      const password = fromEnv || crypto.randomBytes(6).toString("base64url");
      const salt = crypto.randomBytes(16).toString("hex");
      await dbRun(
        `INSERT INTO users (username, role, salt, passwordHash) VALUES (?, ?, ?, ?)
         ON CONFLICT(username) DO UPDATE SET salt = excluded.salt, passwordHash = excluded.passwordHash`,
        [account.username, account.role, salt, hashPassword(password, salt)]
      );
      if (!fromEnv) {
        console.log(`Tài khoản mới: ${account.username} / mật khẩu: ${password} (chỉ hiện một lần, hãy ghi lại)`);
      }
    }
  }

  function readToken(req) {
    const match = /(?:^|;\s*)session=([a-f0-9]{64})/.exec(req.headers.cookie || "");
    return match ? match[1] : null;
  }

  const cookie = (value, maxAge) =>
    `session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;

  function requireLogin(req, res, next) {
    const token = readToken(req);
    const session = token && sessions.get(token);
    if (!session || session.expires < Date.now()) {
      sessions.delete(token);
      return res.status(401).json({ error: "Bạn cần đăng nhập." });
    }
    req.user = { username: session.username, role: session.role };
    return next();
  }

  function requireManager(req, res, next) {
    if (req.user.role !== "manager") {
      return res.status(403).json({ error: "Chỉ quản lý được thực hiện thao tác này." });
    }
    return next();
  }

  async function login(req, res, next) {
    try {
      const { username, password } = req.body || {};
      if (typeof username !== "string" || typeof password !== "string" || password.length > 100) {
        return res.status(400).json({ error: "Thiếu tên đăng nhập hoặc mật khẩu." });
      }
      const name = username.trim().toLowerCase();
      const record = fails.get(name);
      if (record && record.until > Date.now()) {
        return res.status(429).json({ error: "Sai quá nhiều lần, hãy thử lại sau 1 phút." });
      }
      const user = await dbGet("SELECT * FROM users WHERE username = ?", [name]);
      const ok = user && crypto.timingSafeEqual(
        Buffer.from(hashPassword(password, user.salt), "hex"),
        Buffer.from(user.passwordHash, "hex")
      );
      if (!ok) {
        // Chỉ đếm cho tài khoản có thật để bộ nhớ không tăng vô hạn
        if (user) {
          const count = (record ? record.count : 0) + 1;
          fails.set(name, count >= MAX_FAILS ? { count: 0, until: Date.now() + LOCK_MS } : { count, until: 0 });
        }
        return res.status(401).json({ error: "Sai tên đăng nhập hoặc mật khẩu." });
      }
      fails.delete(name);
      const token = crypto.randomBytes(32).toString("hex");
      sessions.set(token, { username: user.username, role: user.role, expires: Date.now() + SESSION_MS });
      res.setHeader("Set-Cookie", cookie(token, SESSION_MS / 1000));
      return res.json({ username: user.username, role: user.role });
    } catch (err) {
      return next(err);
    }
  }

  function logout(req, res) {
    sessions.delete(readToken(req));
    res.setHeader("Set-Cookie", cookie("", 0));
    res.json({ ok: true });
  }

  return { initUsers, requireLogin, requireManager, login, logout };
};
