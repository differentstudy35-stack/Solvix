import express from "express";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import bcrypt from "bcryptjs";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import pg from "pg";
import path from "path";
import { fileURLToPath } from "url";

const { Pool } = pg;
const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!DATABASE_URL || !SESSION_SECRET) {
  console.error("Missing DATABASE_URL or SESSION_SECRET environment variable.");
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: false }
    : false
});

app.use(helmet({
  contentSecurityPolicy: false
}));
app.use(express.json({ limit: "50kb" }));
app.use(cookieParser());
app.use(express.static(path.join(__dirname, "public")));

const cookieOptions = {
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  maxAge: 7 * 24 * 60 * 60 * 1000
};

function signSession(userId) {
  return jwt.sign({ userId }, SESSION_SECRET, { expiresIn: "7d" });
}

async function auth(req, res, next) {
  try {
    const token = req.cookies.solvix_session;
    if (!token) return res.status(401).json({ error: "Not logged in." });

    const payload = jwt.verify(token, SESSION_SECRET);
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, s.id AS session_id, s.csrf_token
       FROM users u JOIN sessions s ON s.user_id = u.id
       WHERE u.id = $1 AND s.expires_at > NOW()
       ORDER BY s.created_at DESC LIMIT 1`,
      [payload.userId]
    );

    if (!rows[0]) return res.status(401).json({ error: "Session expired." });
    req.user = rows[0];
    next();
  } catch {
    res.status(401).json({ error: "Invalid session." });
  }
}

function requireRole(role) {
  return (req, res, next) => {
    if (req.user?.role !== role) {
      return res.status(403).json({ error: "You do not have permission for this action." });
    }
    next();
  };
}

function csrf(req, res, next) {
  const supplied = req.get("x-csrf-token");
  if (!supplied || supplied !== req.user.csrf_token) {
    return res.status(403).json({ error: "Invalid CSRF token." });
  }
  next();
}

app.get("/api/health", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  } catch {
    res.status(500).json({ ok: false });
  }
});

app.post("/api/auth/register", async (req, res) => {
  try {
    const { name, email, password, role } = req.body || {};
    if (!name || !email || !password || !["company", "solver"].includes(role)) {
      return res.status(400).json({ error: "Name, email, password and role are required." });
    }
    if (password.length < 8) {
      return res.status(400).json({ error: "Password must be at least 8 characters." });
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const passwordHash = await bcrypt.hash(password, 12);

    const result = await pool.query(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, email, role`,
      [String(name).trim(), normalizedEmail, passwordHash, role]
    );

    const user = result.rows[0];
    const sessionId = crypto.randomUUID();
    const csrfToken = crypto.randomBytes(32).toString("hex");

    await pool.query(
      `INSERT INTO sessions (id, user_id, csrf_token, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [sessionId, user.id, csrfToken]
    );

    res.cookie("solvix_session", signSession(user.id), cookieOptions);
    res.json({ user, csrfToken });
  } catch (err) {
    if (err.code === "23505") return res.status(409).json({ error: "Email is already registered." });
    console.error(err);
    res.status(500).json({ error: "Registration failed." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const { rows } = await pool.query(
      "SELECT id, name, email, password_hash, role FROM users WHERE email = $1",
      [String(email || "").trim().toLowerCase()]
    );
    const user = rows[0];

    if (!user || !(await bcrypt.compare(String(password || ""), user.password_hash))) {
      return res.status(401).json({ error: "Invalid email or password." });
    }

    const sessionId = crypto.randomUUID();
    const csrfToken = crypto.randomBytes(32).toString("hex");

    await pool.query(
      `INSERT INTO sessions (id, user_id, csrf_token, expires_at)
       VALUES ($1, $2, $3, NOW() + INTERVAL '7 days')`,
      [sessionId, user.id, csrfToken]
    );

    res.cookie("solvix_session", signSession(user.id), cookieOptions);
    res.json({
      user: { id: user.id, name: user.name, email: user.email, role: user.role },
      csrfToken
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Login failed." });
  }
});

app.post("/api/auth/logout", auth, csrf, async (req, res) => {
  await pool.query("DELETE FROM sessions WHERE id = $1", [req.user.session_id]);
  res.clearCookie("solvix_session", cookieOptions);
  res.json({ ok: true });
});

app.get("/api/auth/me", auth, async (req, res) => {
  res.json({
    user: {
      id: req.user.id,
      name: req.user.name,
      email: req.user.email,
      role: req.user.role
    },
    csrfToken: req.user.csrf_token
  });
});

app.get("/api/problems", async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT p.id, p.title, p.description, p.created_at,
              u.name AS company_name
       FROM problems p
       JOIN users u ON u.id = p.company_id
       ORDER BY p.created_at DESC`
    );
    res.json({ problems: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load problems." });
  }
});

app.post("/api/problems", auth, csrf, requireRole("company"), async (req, res) => {
  const { title, description } = req.body || {};
  if (!title || !description) {
    return res.status(400).json({ error: "Title and description are required." });
  }

  try {
    const { rows } = await pool.query(
      `INSERT INTO problems (company_id, title, description)
       VALUES ($1, $2, $3)
       RETURNING id, title, description, created_at`,
      [req.user.id, String(title).trim(), String(description).trim()]
    );
    res.status(201).json({
      problem: { ...rows[0], company_name: req.user.name }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create problem." });
  }
});

app.post("/api/problems/:id/solutions", auth, csrf, requireRole("solver"), async (req, res) => {
  const problemId = Number(req.params.id);
  const body = String(req.body?.body || "").trim();

  if (!Number.isInteger(problemId) || !body) {
    return res.status(400).json({ error: "A valid problem and solution are required." });
  }

  try {
    const problem = await pool.query(
      "SELECT id, company_id FROM problems WHERE id = $1",
      [problemId]
    );
    if (!problem.rows[0]) return res.status(404).json({ error: "Problem not found." });

    const { rows } = await pool.query(
      `INSERT INTO solutions (problem_id, solver_id, body)
       VALUES ($1, $2, $3)
       RETURNING id, problem_id, body, created_at`,
      [problemId, req.user.id, body]
    );

    res.status(201).json({ solution: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "You already submitted a solution for this problem." });
    }
    console.error(err);
    res.status(500).json({ error: "Could not submit solution." });
  }
});

/*
  PRIVACY RULE:
  This endpoint is ONLY available to a company, and it returns
  solutions only when that company owns the requested problem.
*/
app.get("/api/company/problems/:id/solutions", auth, csrf, requireRole("company"), async (req, res) => {
  const problemId = Number(req.params.id);

  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.body, s.created_at, u.name AS solver_name
       FROM solutions s
       JOIN problems p ON p.id = s.problem_id
       JOIN users u ON u.id = s.solver_id
       WHERE s.problem_id = $1 AND p.company_id = $2
       ORDER BY s.created_at DESC`,
      [problemId, req.user.id]
    );
    res.json({ solutions: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load solutions." });
  }
});

app.get("/api/company/problems", auth, csrf, requireRole("company"), async (req, res) => {
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.description, p.created_at,
            (SELECT COUNT(*) FROM solutions s WHERE s.problem_id = p.id) AS solution_count
     FROM problems p
     WHERE p.company_id = $1
     ORDER BY p.created_at DESC`,
    [req.user.id]
  );
  res.json({ problems: rows });
});

app.get("/api/solver/solutions", auth, csrf, requireRole("solver"), async (req, res) => {
  const { rows } = await pool.query(
    `SELECT s.id, s.body, s.created_at,
            p.id AS problem_id, p.title AS problem_title
     FROM solutions s
     JOIN problems p ON p.id = s.problem_id
     WHERE s.solver_id = $1
     ORDER BY s.created_at DESC`,
    [req.user.id]
  );
  res.json({ solutions: rows });
});

app.get("*", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Solvix running on port ${PORT}`);
});
