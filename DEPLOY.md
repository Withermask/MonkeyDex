# MonkeyDex — Deploy Guide

## Architecture
- **Frontend** (`index.html`) → Cloudflare Pages (free, always up, global CDN)
- **Backend** (`server.js`) → Render.com (free tier, always up with a workaround)

---

## Step 1: Prepare Your Repository (GitHub)

1. Create a new GitHub repository (e.g., `monkeydex`)
2. Upload all files to it:
   ```
   monkeydex/
   ├── index.html
   ├── server.js
   ├── package.json
   ├── .gitignore
   └── DEPLOY.md
   ```
3. Create `.gitignore`:
   ```
   node_modules/
   gamedata.json
   ```
4. Push to GitHub

---

## Step 2: Deploy Backend to Render.com (Free — Always Up)

### Why Render?
- Free tier is generous
- Does NOT spin down on the paid Starter plan, but the free tier spins down after 15 min of inactivity
- **Fix for free tier spin-down**: Use UptimeRobot (free) to ping your server every 14 minutes

### Deploy Steps

1. Go to https://render.com and sign up (free)
2. Click **New → Web Service**
3. Connect your GitHub repo
4. Configure:
   - **Name**: `monkeydex-server`
   - **Runtime**: Node
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
   - **Plan**: Free
5. Add Environment Variables (click "Environment"):
   - `JWT_SECRET` → generate a random 32+ character string (e.g., go to https://randomkeygen.com)
   - `NODE_ENV` → `production`
6. Click **Create Web Service**
7. Wait ~2 minutes for deploy. Your server URL will be like:
   `https://monkeydex-server.onrender.com`

### Keep Free Tier Always Awake (UptimeRobot)
1. Go to https://uptimerobot.com — sign up free
2. Add New Monitor:
   - Type: HTTP(s)
   - URL: `https://monkeydex-server.onrender.com/health`
   - Interval: 5 minutes
3. Done — your server will never sleep!

### Persistent Data on Render Free Tier
⚠️ Render free tier has **ephemeral storage** — `gamedata.json` is wiped on redeploy.

**To get persistent storage (recommended):**

**Option A: Render Disk** (Render paid, $7/mo)
- In Render dashboard → your service → Disks → Add Disk
- Mount path: `/var/data`
- Update `server.js` line: `const DATA_FILE = path.join('/var/data', 'gamedata.json');`

**Option B: Use a free database instead (best for production)**
Replace file storage with **MongoDB Atlas** free tier:
1. Sign up at https://mongodb.com/atlas (free 512MB)
2. Create cluster → get connection string
3. `npm install mongoose`
4. Replace the file-based DB in `server.js` with MongoDB calls

**Option C: Upstash Redis** (free tier, 10k commands/day)
1. Sign up at https://upstash.com
2. Create Redis database → get REST URL + token
3. Replace storage calls

---

## Step 3: Update Frontend with Your Server URL

1. Open `index.html`
2. Find line ~25:
   ```javascript
   : 'https://YOUR-SERVER-URL.onrender.com';
   ```
3. Replace with your actual Render URL:
   ```javascript
   : 'https://monkeydex-server.onrender.com';
   ```
4. Save and push to GitHub

---

## Step 4: Deploy Frontend to Cloudflare Pages (Free — Global CDN)

1. Go to https://pages.cloudflare.com — sign up free (just needs email)
2. Click **Create Application → Pages → Connect to Git**
3. Connect your GitHub account and select your `monkeydex` repo
4. Configure build:
   - **Project name**: `monkeydex` (your URL will be `monkeydex.pages.dev`)
   - **Build command**: _(leave empty)_
   - **Build output directory**: `/` (root)
   - **Root directory**: `/` (root)
5. Click **Save and Deploy**
6. Wait ~30 seconds. Your game is live at:
   `https://monkeydex.pages.dev`

### Custom Domain (Optional, Free)
If you own a domain:
1. In Cloudflare Pages → your project → Custom Domains
2. Add your domain
3. Cloudflare handles SSL automatically

---

## Step 5: Verify Everything Works

Test checklist:
- [ ] `https://monkeydex.pages.dev` loads the game
- [ ] `https://monkeydex-server.onrender.com/health` returns `{"ok":true,...}`
- [ ] Register an account in the game
- [ ] Login works
- [ ] WebSocket chat shows "connected" (no errors in browser console)
- [ ] UptimeRobot shows your server as "Up"

---

## Environment Summary

| Component | Service | Cost | URL Pattern |
|-----------|---------|------|-------------|
| Frontend | Cloudflare Pages | FREE | `yourname.pages.dev` |
| Backend API | Render.com | FREE | `yourname.onrender.com` |
| Keep-alive | UptimeRobot | FREE | monitors your /health |
| Database (optional) | MongoDB Atlas | FREE | cloud.mongodb.com |

---

## Local Development

```bash
# Install dependencies
npm install

# Run server locally
node server.js
# Server runs at http://localhost:3000
# Open index.html directly in browser (it auto-detects localhost)
```

---

## Troubleshooting

**CORS errors in browser console**
- Make sure your Render URL in `index.html` matches exactly (no trailing slash)
- Render URL should be `https://` not `http://`

**WebSocket not connecting**
- The code auto-converts `http://` → `ws://` and `https://` → `wss://`
- Render supports WebSocket on all plans including free

**Game data lost after Render redeploy**
- Expected on free tier without a disk/database
- Set up MongoDB Atlas (free) for persistence

**"Server unreachable" on login**  
- This is expected if Render's free server is spinning up (takes ~30s first request)
- Game auto-falls back to offline mode
- UptimeRobot prevents this after setup

---

## Updating Your Game

1. Edit files locally
2. `git add . && git commit -m "update" && git push`
3. Cloudflare Pages auto-redeploys frontend in ~30 seconds
4. Render auto-redeploys server in ~2 minutes
