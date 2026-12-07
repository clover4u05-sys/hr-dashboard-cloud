const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = path.join(__dirname, 'hr_dashboard.db');
const API_KEY = (process.env.HR_API_KEY || '').trim();

const ALLOWED_COLLECTIONS = new Set([
  'employees',
  'departments',
  'tasks',
  'objectives',
  'attendance',
  'movement',
  'recruitment',
  'recruitmentNeed',
  'recruitmentHired',
  'approvals',
  'members',
  'leaveCategories',
  'mdCategories'
]);

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// Serve HRDashboard.html & hr-server-sync.js from the same directory (and parent fallback)
app.use(express.static(__dirname));
app.use(express.static(path.join(__dirname, '..')));

// Optional Bearer API Key middleware (only enforced if HR_API_KEY env var is set)
app.use('/api/hr', (req, res, next) => {
  if (!API_KEY) return next();
  const auth = req.headers.authorization || '';
  if (auth === `Bearer ${API_KEY}`) return next();
  return res.status(401).json({ error: 'Unauthorized: Invalid API Key' });
});

const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('SQLite connection error:', err.message);
    process.exit(1);
  }
  console.log('Connected to SQLite database:', DB_PATH);
});

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS hr_state (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
});

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

async function loadState() {
  const row = await dbGet('SELECT payload_json, updated_at FROM hr_state WHERE id = ?', ['default']);
  if (!row) return { state: null, updatedAt: null };
  return { state: JSON.parse(row.payload_json), updatedAt: row.updated_at };
}

async function saveState(stateObj) {
  const now = new Date().toISOString();
  await dbRun(
    `INSERT INTO hr_state (id, payload_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
    ['default', JSON.stringify(stateObj), now]
  );
  return now;
}

// Health endpoints (matches both /api/hr/health and /api/health)
app.get(['/api/hr/health', '/api/health'], (req, res) => {
  res.json({ ok: true, service: 'HRDashboard Server', timestamp: new Date().toISOString() });
});

// Full Snapshot GET
app.get('/api/hr/snapshot', async (req, res) => {
  try {
    const { state, updatedAt } = await loadState();
    res.json({ data: state, updatedAt });
  } catch (err) {
    console.error('GET /api/hr/snapshot error:', err);
    res.status(500).json({ error: 'Failed to load HR snapshot' });
  }
});

// Full Snapshot PUT
app.put('/api/hr/snapshot', async (req, res) => {
  try {
    const payload = req.body && req.body.data ? req.body.data : req.body;
    if (!payload || typeof payload !== 'object') {
      return res.status(400).json({ error: 'Invalid HR snapshot payload' });
    }
    const updatedAt = await saveState(payload);
    res.json({ ok: true, updatedAt });
  } catch (err) {
    console.error('PUT /api/hr/snapshot error:', err);
    res.status(500).json({ error: 'Failed to save HR snapshot' });
  }
});

// Full Snapshot DELETE (Reset)
app.delete('/api/hr/snapshot', async (req, res) => {
  try {
    await dbRun('DELETE FROM hr_state WHERE id = ?', ['default']);
    res.json({ ok: true, resetAt: new Date().toISOString() });
  } catch (err) {
    console.error('DELETE /api/hr/snapshot error:', err);
    res.status(500).json({ error: 'Failed to reset HR snapshot' });
  }
});

// Individual Collection Record Sync (POST / PUT) matching serverSync.syncRecord()
app.post('/api/hr/:collection', upsertCollectionRecord);
app.put('/api/hr/:collection', upsertCollectionRecord);

async function upsertCollectionRecord(req, res) {
  const { collection } = req.params;
  if (!ALLOWED_COLLECTIONS.has(collection)) {
    return res.status(404).json({ error: `Unknown collection: ${collection}` });
  }
  try {
    const record = req.body;
    if (!record || typeof record !== 'object') {
      return res.status(400).json({ error: 'Invalid record payload' });
    }

    const { state } = await loadState();
    const current = state && typeof state === 'object' ? state : {};
    if (!Array.isArray(current[collection])) current[collection] = [];

    if (collection === 'departments') {
      const deptName = String(record.name || '').trim();
      if (deptName && !current.departments.some(d => String(d).toLowerCase() === deptName.toLowerCase())) {
        current.departments.push(deptName);
      }
    } else if (record.id !== undefined) {
      const idx = current[collection].findIndex(item => item && item.id === record.id);
      if (idx >= 0) current[collection][idx] = record;
      else current[collection].unshift(record);
    } else {
      current[collection].unshift(record);
    }

    const updatedAt = await saveState(current);
    res.json({ ok: true, collection, updatedAt });
  } catch (err) {
    console.error(`UPSERT /api/hr/${collection} error:`, err);
    res.status(500).json({ error: `Failed to sync ${collection}` });
  }
}

// Individual Collection Record DELETE matching serverSync.syncRecord(..., 'DELETE')
app.delete('/api/hr/:collection/:id', async (req, res) => {
  const { collection, id } = req.params;
  if (!ALLOWED_COLLECTIONS.has(collection)) {
    return res.status(404).json({ error: `Unknown collection: ${collection}` });
  }
  try {
    const decodedId = decodeURIComponent(id);
    const { state } = await loadState();
    if (!state || typeof state !== 'object') {
      return res.json({ ok: true, collection, deletedId: decodedId });
    }

    if (Array.isArray(state[collection])) {
      if (collection === 'departments') {
        state.departments = state.departments.filter(
          d => String(d).toLowerCase() !== decodedId.toLowerCase()
        );
      } else {
        state[collection] = state[collection].filter(
          item => String(item?.id ?? item) !== decodedId
        );
      }
    }

    const updatedAt = await saveState(state);
    res.json({ ok: true, collection, deletedId: decodedId, updatedAt });
  } catch (err) {
    console.error(`DELETE /api/hr/${collection}/${id} error:`, err);
    res.status(500).json({ error: `Failed to delete from ${collection}` });
  }
});

// Default route to open HRDashboard.html
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'HRDashboard.html'));
});

app.listen(PORT, () => {
  console.log(`HRDashboard Server running at http://localhost:${PORT}`);
});