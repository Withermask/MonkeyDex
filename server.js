/**
 * MonkeyDex Multiplayer Server
 * Express + WebSocket server for accounts, trading, and PvP battles
 */

const express = require('express');
const { WebSocketServer } = require('ws');
const http = require('http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const cors = require('cors');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const JWT_SECRET = process.env.JWT_SECRET || 'monkeydex-secret-change-in-production-' + Math.random();
const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'gamedata.json');

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(cors({ origin: '*' }));
app.use(express.json({ limit: '5mb' }));
app.use(express.static(__dirname));

// ─── Data Store (file-backed) ─────────────────────────────────────────────────
let DB = { users: {}, trades: {}, battles: {} };

function loadDB() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      DB = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      DB.users = DB.users || {};
      DB.trades = DB.trades || {};
      DB.battles = DB.battles || {};
    }
  } catch (e) { console.error('DB load error:', e.message); }
}

function saveDB() {
  try { fs.writeFileSync(DATA_FILE, JSON.stringify(DB, null, 2)); }
  catch (e) { console.error('DB save error:', e.message); }
}

loadDB();
setInterval(saveDB, 30000); // auto-save every 30s

// ─── Auth Helpers ─────────────────────────────────────────────────────────────
function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ error: 'No token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch { res.status(401).json({ error: 'Invalid token' }); }
}

// ─── WebSocket connections by userId ─────────────────────────────────────────
const wsClients = new Map(); // userId -> ws

function sendToUser(userId, msg) {
  const ws = wsClients.get(userId);
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(msg, excludeId) {
  const str = JSON.stringify(msg);
  for (const [uid, ws] of wsClients) {
    if (uid !== excludeId && ws.readyState === 1) ws.send(str);
  }
}

// ─── Auth Routes ──────────────────────────────────────────────────────────────
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Username and password required' });
  if (username.length < 3 || username.length > 20) return res.status(400).json({ error: 'Username must be 3-20 chars' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 chars' });
  const key = username.toLowerCase();
  if (DB.users[key]) return res.status(409).json({ error: 'Username taken' });
  
  const hash = await bcrypt.hash(password, 10);
  const userId = uuidv4();
  DB.users[key] = {
    userId, username, hash,
    createdAt: Date.now(),
    score: 0, money: 100,
    monkeys: [], party: [], graveyard: [],
    shopUpgrades: {},
    tradeHistory: []
  };
  saveDB();
  const token = jwt.sign({ userId, username }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, username, userId, message: 'Account created!' });
});

app.post('/api/login', async (req, res) => {
  const { username, password } = req.body;
  const key = username?.toLowerCase();
  const user = DB.users[key];
  if (!user) return res.status(401).json({ error: 'Invalid credentials' });
  const ok = await bcrypt.compare(password, user.hash);
  if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
  const token = jwt.sign({ userId: user.userId, username: user.username }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, username: user.username, userId: user.userId, message: 'Welcome back!' });
});

// ─── Player Data Sync ─────────────────────────────────────────────────────────
app.get('/api/save', authMiddleware, (req, res) => {
  const key = req.user.username.toLowerCase();
  const user = DB.users[key];
  if (!user) return res.status(404).json({ error: 'User not found' });
  // Return cloud save (exclude hash)
  const { hash, ...safe } = user;
  res.json(safe);
});

app.post('/api/save', authMiddleware, (req, res) => {
  const key = req.user.username.toLowerCase();
  const user = DB.users[key];
  if (!user) return res.status(404).json({ error: 'User not found' });
  // Merge save data
  const { monkeys, party, graveyard, shopUpgrades, score, money } = req.body;
  if (monkeys !== undefined) user.monkeys = monkeys;
  if (party !== undefined) user.party = party;
  if (graveyard !== undefined) user.graveyard = graveyard;
  if (shopUpgrades !== undefined) user.shopUpgrades = shopUpgrades;
  if (score !== undefined) user.score = score;
  if (money !== undefined) user.money = money;
  user.lastSaved = Date.now();
  saveDB();
  res.json({ ok: true });
});

// ─── Leaderboard ──────────────────────────────────────────────────────────────
app.get('/api/leaderboard', (req, res) => {
  const entries = Object.values(DB.users)
    .map(u => ({ username: u.username, score: u.score || 0, monkeyCount: (u.monkeys||[]).length }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 20);
  res.json(entries);
});

// ─── Online Players ───────────────────────────────────────────────────────────
app.get('/api/online', authMiddleware, (req, res) => {
  const online = [];
  for (const [uid] of wsClients) {
    // Find username
    const user = Object.values(DB.users).find(u => u.userId === uid);
    if (user) online.push({ userId: uid, username: user.username });
  }
  res.json(online);
});

// ─── Trade Routes ─────────────────────────────────────────────────────────────
app.post('/api/trade/offer', authMiddleware, (req, res) => {
  const { targetUsername, offeredMonkeyIds, requestedMonkeyIds } = req.body;
  const senderKey = req.user.username.toLowerCase();
  const targetKey = targetUsername?.toLowerCase();
  const sender = DB.users[senderKey];
  const target = DB.users[targetKey];
  if (!target) return res.status(404).json({ error: 'Player not found' });
  if (targetKey === senderKey) return res.status(400).json({ error: 'Cannot trade with yourself' });

  // Validate sender owns the offered monkeys
  const senderMonkeyIds = sender.monkeys.map(m => m.id);
  for (const id of offeredMonkeyIds) {
    if (!senderMonkeyIds.includes(id)) return res.status(400).json({ error: `You don't own monkey ${id}` });
  }

  const tradeId = uuidv4();
  DB.trades[tradeId] = {
    tradeId,
    status: 'pending',
    senderId: sender.userId,
    senderUsername: sender.username,
    targetId: target.userId,
    targetUsername: target.username,
    offeredMonkeyIds,
    requestedMonkeyIds,
    createdAt: Date.now()
  };
  saveDB();

  // Notify target via WebSocket
  sendToUser(target.userId, {
    type: 'trade_offer',
    trade: DB.trades[tradeId]
  });

  res.json({ tradeId, message: 'Trade offer sent!' });
});

app.get('/api/trade/inbox', authMiddleware, (req, res) => {
  const userId = req.user.userId;
  const trades = Object.values(DB.trades).filter(t =>
    (t.targetId === userId || t.senderId === userId) && t.status === 'pending'
  );
  res.json(trades);
});

app.post('/api/trade/accept', authMiddleware, (req, res) => {
  const { tradeId } = req.body;
  const trade = DB.trades[tradeId];
  if (!trade) return res.status(404).json({ error: 'Trade not found' });
  if (trade.targetId !== req.user.userId) return res.status(403).json({ error: 'Not your trade' });
  if (trade.status !== 'pending') return res.status(400).json({ error: 'Trade no longer pending' });

  const senderKey = trade.senderUsername.toLowerCase();
  const targetKey = trade.targetUsername.toLowerCase();
  const sender = DB.users[senderKey];
  const target = DB.users[targetKey];

  // Swap monkeys
  const offeredMonkeys = trade.offeredMonkeyIds.map(id => sender.monkeys.find(m => m.id === id)).filter(Boolean);
  const requestedMonkeys = trade.requestedMonkeyIds.map(id => target.monkeys.find(m => m.id === id)).filter(Boolean);

  if (offeredMonkeys.length !== trade.offeredMonkeyIds.length) {
    trade.status = 'cancelled';
    saveDB();
    return res.status(400).json({ error: 'Some offered monkeys no longer available' });
  }

  // Remove from sender, add to target
  sender.monkeys = sender.monkeys.filter(m => !trade.offeredMonkeyIds.includes(m.id));
  target.monkeys = [...target.monkeys, ...offeredMonkeys];

  // Remove from target, add to sender
  target.monkeys = target.monkeys.filter(m => !trade.requestedMonkeyIds.includes(m.id));
  sender.monkeys = [...sender.monkeys, ...requestedMonkeys];

  // Remove traded monkeys from parties if present
  sender.party = (sender.party || []).filter(id => !trade.offeredMonkeyIds.includes(id));
  target.party = (target.party || []).filter(id => !trade.requestedMonkeyIds.includes(id));

  trade.status = 'completed';
  trade.completedAt = Date.now();

  sender.tradeHistory = sender.tradeHistory || [];
  target.tradeHistory = target.tradeHistory || [];
  sender.tradeHistory.push(tradeId);
  target.tradeHistory.push(tradeId);

  saveDB();

  // Notify both
  sendToUser(sender.userId, { type: 'trade_completed', tradeId, message: `${target.username} accepted your trade!` });
  sendToUser(target.userId, { type: 'trade_completed', tradeId, message: 'Trade completed!' });

  res.json({ ok: true, message: 'Trade completed!' });
});

app.post('/api/trade/decline', authMiddleware, (req, res) => {
  const { tradeId } = req.body;
  const trade = DB.trades[tradeId];
  if (!trade) return res.status(404).json({ error: 'Trade not found' });
  if (trade.targetId !== req.user.userId && trade.senderId !== req.user.userId) {
    return res.status(403).json({ error: 'Not your trade' });
  }
  trade.status = 'declined';
  saveDB();
  sendToUser(trade.senderId, { type: 'trade_declined', tradeId });
  res.json({ ok: true });
});

// ─── Battle Matchmaking ───────────────────────────────────────────────────────
let battleQueue = []; // [{userId, username, ws}]
const activeBattles = new Map(); // battleId -> battleState

app.post('/api/battle/challenge', authMiddleware, (req, res) => {
  const { targetUsername } = req.body;
  const senderKey = req.user.username.toLowerCase();
  const targetKey = targetUsername?.toLowerCase();
  const sender = DB.users[senderKey];
  const target = DB.users[targetKey];
  if (!target) return res.status(404).json({ error: 'Player not found' });

  const battleId = uuidv4();
  DB.battles[battleId] = {
    battleId,
    status: 'pending',
    challengerId: sender.userId,
    challengerUsername: sender.username,
    defenderId: target.userId,
    defenderUsername: target.username,
    createdAt: Date.now()
  };
  saveDB();

  sendToUser(target.userId, {
    type: 'battle_challenge',
    battleId,
    from: sender.username
  });

  res.json({ battleId, message: 'Challenge sent!' });
});

app.post('/api/battle/accept', authMiddleware, (req, res) => {
  const { battleId } = req.body;
  const battle = DB.battles[battleId];
  if (!battle) return res.status(404).json({ error: 'Battle not found' });
  if (battle.defenderId !== req.user.userId) return res.status(403).json({ error: 'Not your battle' });
  if (battle.status !== 'pending') return res.status(400).json({ error: 'Battle no longer pending' });

  battle.status = 'active';
  saveDB();

  // Notify challenger
  sendToUser(battle.challengerId, {
    type: 'battle_start',
    battleId,
    opponent: battle.defenderUsername
  });

  res.json({ ok: true, battleId });
});

// ─── WebSocket Handler ────────────────────────────────────────────────────────
wss.on('connection', (ws) => {
  let userId = null;

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());

      // Authenticate WebSocket
      if (msg.type === 'auth') {
        try {
          const decoded = jwt.verify(msg.token, JWT_SECRET);
          userId = decoded.userId;
          wsClients.set(userId, ws);
          ws.send(JSON.stringify({ type: 'auth_ok', userId }));
          // Notify others
          broadcast({ type: 'player_online', userId, username: decoded.username }, userId);
        } catch {
          ws.send(JSON.stringify({ type: 'auth_error', error: 'Invalid token' }));
        }
        return;
      }

      if (!userId) {
        ws.send(JSON.stringify({ type: 'error', error: 'Not authenticated' }));
        return;
      }

      // Battle moves
      if (msg.type === 'battle_move') {
        const { battleId, move } = msg;
        const battleState = activeBattles.get(battleId);
        if (battleState) {
          battleState.moves[userId] = move;
          // If both players have submitted, resolve turn
          const playerIds = [battleState.player1Id, battleState.player2Id];
          if (playerIds.every(id => battleState.moves[id])) {
            // Relay to both
            playerIds.forEach(pid => {
              sendToUser(pid, {
                type: 'battle_turn_result',
                battleId,
                moves: battleState.moves
              });
            });
            battleState.moves = {};
          }
        } else {
          // Simple relay: find opponent and forward
          const dbBattle = Object.values(DB.battles).find(b => b.battleId === battleId && b.status === 'active');
          if (dbBattle) {
            const opponentId = dbBattle.challengerId === userId ? dbBattle.defenderId : dbBattle.challengerId;
            sendToUser(opponentId, { type: 'battle_move', battleId, move, from: userId });
          }
        }
      }

      // Battle end
      if (msg.type === 'battle_end') {
        const { battleId, winnerId, loserScore } = msg;
        const dbBattle = DB.battles[battleId];
        if (dbBattle) {
          dbBattle.status = 'completed';
          dbBattle.winnerId = winnerId;
          dbBattle.completedAt = Date.now();
          // Award score
          const winner = Object.values(DB.users).find(u => u.userId === winnerId);
          if (winner) { winner.score = (winner.score || 0) + 50; }
          saveDB();
          const opponentId = dbBattle.challengerId === userId ? dbBattle.defenderId : dbBattle.challengerId;
          sendToUser(opponentId, { type: 'battle_end', battleId, winnerId });
        }
      }

      // Chat / ping
      if (msg.type === 'ping') ws.send(JSON.stringify({ type: 'pong' }));

      if (msg.type === 'chat') {
        const user = Object.values(DB.users).find(u => u.userId === userId);
        if (user) {
          broadcast({
            type: 'chat',
            username: user.username,
            message: msg.message?.substring(0, 200),
            at: Date.now()
          });
        }
      }

    } catch (e) { console.error('WS msg error:', e.message); }
  });

  ws.on('close', () => {
    if (userId) {
      wsClients.delete(userId);
      const user = Object.values(DB.users).find(u => u.userId === userId);
      if (user) broadcast({ type: 'player_offline', userId, username: user.username });
    }
  });
});

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => res.json({ ok: true, users: Object.keys(DB.users).length, uptime: process.uptime() }));

server.listen(PORT, () => console.log(`MonkeyDex server running on port ${PORT}`));
