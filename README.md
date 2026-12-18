# PokeZinc · Pokédex

A small, low-maintenance pixel showcase of all 1025 Pokémon, split across the hybrid cloud:

```
 visitor's browser
       │  http://<EC2 public IP>/
       ▼
 ┌──────────── AWS EC2 (public) ────────────┐        ┌──────── Debian VM (private) ────────┐
 │ frontend  (nginx, port 80)                │        │ backend  (Node, port 3000)          │
 │  • serves the page                        │ ─────► │  • /api/featured  (today's pick)    │
 │                                           │        │  • /api/generations/:n              │
 │  • forwards /api/* to BACKEND_URL         │Tailscale│  • /api/pokemon/:id                 │
 │  • rate limit 10 req/s per visitor        │        │  • caches PokeAPI results in memory │
 └───────────────────────────────────────────┘        └──────────────┬──────────────────────┘
       sprite images load straight from                              │ https
       raw.githubusercontent.com/PokeAPI/sprites                     ▼
                                                                pokeapi.co
```

Why it is low maintenance: no database, no npm dependencies, no frontend build step.
Pokémon data never changes, so the backend caches it forever (a few MB) and only
calls PokeAPI again after a restart.

## Folders

| Folder | Pipeline detects | Port | Deploy to |
|---|---|---|---|
| `backend` | Node app (`package.json` with `start`) | 3000 | Debian VM (private slot) |
| `frontend` | Dockerfile | 80 | EC2 (public slot) |

## One-time setup

### 1. Link EC2 and the VM with Tailscale

EC2 is on the internet; the VM is on your home or college network. EC2 can't reach it
directly, so both join a free private Tailscale network.

On **both** machines:
```bash
curl -fsSL https://tailscale.com/install.sh | sh
sudo tailscale up          # opens a login link; use the same account on both
```
On the **VM**, note its Tailscale address:
```bash
tailscale ip -4            # e.g. 100.101.102.103
```

### 2. Point the frontend at the VM

In `frontend/Dockerfile`, change one line to the VM's Tailscale IP:
```dockerfile
ENV BACKEND_URL=http://100.101.102.103:3000 \
```
Use the IP, not a hostname. Then commit and push.

### 3. In the console (http://127.0.0.1:4000)

- **Apps** step:
  - backend: repo = `https://github.com/HowlVFX/PokeZinc`, branch `main`, folder `backend`, port `3000`, server = the Debian VM
  - frontend: same repo, folder `frontend`, port `80`, server = the EC2 instance
- **Firewall** step: the app ports are opened automatically (3000 on the VM, 80 on EC2).
- **AWS Security Group**: also allow inbound TCP 80 from 0.0.0.0/0, or the site won't open.
- **Jenkins** step: create/update jobs → run firewall → run deploy.

Open `http://<EC2 public IP>/`. The badge in the top-right says which server answered,
e.g. `API · debian-vm · virtualbox`. That's your proof the two halves are talking.

## Checking it

```bash
# on the VM
curl http://127.0.0.1:3000/api/health
# on EC2 (proves the Tailscale link and the VM firewall)
curl http://100.101.102.103:3000/api/health
# from anywhere
curl http://<EC2 public IP>/api/health
```

If the page shows **"API asleep"**: the VM is off, the backend container stopped, Tailscale is down
on one side, or `BACKEND_URL` has the wrong IP. Run the three curls in order to find which link broke.

## Running locally (optional)

```bash
cd backend && npm start                  # http://127.0.0.1:3000/api/health
docker build -t pokedex-fe frontend
docker run --rm -p 8080:80 -e BACKEND_URL=http://host.docker.internal:3000 pokedex-fe
# open http://localhost:8080
```

Backend tests (no internet needed, they use a fake PokeAPI): `cd backend && npm test`

## Credits

Sprites: [PokeAPI/sprites](https://github.com/PokeAPI/sprites). Data: [pokeapi.co](https://pokeapi.co).
Font: Press Start 2P (SIL Open Font License, see `frontend/public/fonts/OFL-LICENSE.txt`).
A non-commercial fan project, not affiliated with Nintendo, Game Freak or The Pokémon Company.
