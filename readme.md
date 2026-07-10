# simple-tunnel — build checklist

## From Localhost to VPS

Steps to take this from "works on my machine" to a real deployment. Replace `tunnel.domain.com` / `YOUR_VPS_IP` with your own values throughout.

**1. DNS — point your domain at the VPS**

Add these records at your DNS provider (architecture.md §13):

```
Type: A    Name: *.tunnel      Value: YOUR_VPS_IP   # port = 8080 (public tunnel traffic)
Type: A    Name: tunnel        Value: YOUR_VPS_IP   # port = 8080 (public tunnel traffic)
Type: A    Name: agent.tunnel  Value: YOUR_VPS_IP   # port = 8081 (agent WSS control channel)
Type: A    Name: admin.tunnel  Value: YOUR_VPS_IP   # port = 8082 (agent WSS control channel)
```


**2. Get the code onto the VPS**

```bash
ssh you@YOUR_VPS_IP
git clone <this-repo-url> simple-tunnel && cd simple-tunnel
# or: scp -r local-tunnel/ you@YOUR_VPS_IP:~/simple-tunnel
```

**3. Configure secrets**

```bash
cp .env.example .env
# edit .env and set a long random ADMIN_TOKEN, e.g.:
openssl rand -hex 32
```

**4. Build and start the relay**

```bash
docker compose up -d --build
docker compose logs -f relay   # confirm all three ports come up, then Ctrl-C
```

**5. Get a wildcard TLS certificate** (architecture.md §14 — DNS-01 challenge required for wildcards)

```bash
sudo apt install certbot
sudo certbot certonly --manual --preferred-challenges dns \
  -d "tunnel.domain.com" -d "*.tunnel.domain.com"
# follow the prompts to add the _acme-challenge TXT record it gives you
```

**6. Install the Nginx config**

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/simple-tunnel
sudo ln -s /etc/nginx/sites-available/simple-tunnel /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
```

**7. Create your first token** (run against the container, using the `ADMIN_TOKEN` from step 3)

```bash
docker compose exec relay node packages/relay/dist/tokens-cli.js create \
  --pattern "*.tunnel.domain.com" --max 10 --label "my-first-token"
# copy the printed token — it's shown only once
```

**8. From your local machine, expose something**

```bash
node packages/agent/dist/cli.js expose \
  --server wss://agent.tunnel.domain.com \
  --token <token-from-step-7> \
  --name example-app \
  --target http://127.0.0.1:3000
```

Or with the packaged executable (no Node install required on the machine you're exposing from):

```bash
./packages/agent/dist/simple-tunnel.exe expose --server wss://... --token ... --name ... --target ...
```

**9. Verify**

```bash
curl -I https://example-app.tunnel.domain.com
```

If DNS/TLS/relay are all correct, you'll see your local app's response headers come back over HTTPS.
