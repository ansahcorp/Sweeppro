# App-wide data sanity probe.
# Logs in as the demo user + admin, walks every GET endpoint, and flags:
#   - HTTP 5xx
#   - NaN / Infinity anywhere in a payload (as strings or raw)
#   - absurd magnitudes in money-like fields (> 1e12) and negative balances
#   - percentage-like fields outside 0..10000 (allowing basis-point style)
# Usage: python scripts/sanity_probe.py [baseUrl]
import json, re, sys, urllib.request, urllib.error

BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4000'

def req(method, path, token=None, body=None):
    r = urllib.request.Request(BASE + path, method=method)
    if token: r.add_header('Authorization', 'Bearer ' + token)
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        r.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(r, data, timeout=30) as resp:
            raw = resp.read().decode('utf-8', 'replace')
            return resp.status, (json.loads(raw) if raw.strip().startswith(('{', '[')) else raw)
    except urllib.error.HTTPError as e:
        raw = e.read().decode('utf-8', 'replace')
        try: return e.code, json.loads(raw)
        except Exception: return e.code, raw

def login(email):
    s, b = req('POST', '/api/auth/login', body={'email': email, 'password': 'demo1234'})
    assert s == 200, f'login {email} -> {s} {b}'
    return b['token']

user_tok = login('user@sweep.pro')
admin_tok = login('admin@sweep.pro')

# Path-param resolvers: fetch ids the endpoints need
def first_id(path, key='id', token=None):
    s, b = req('GET', path, token or user_tok)
    if s == 200 and isinstance(b, list) and b: return b[0].get(key)
    if s == 200 and isinstance(b, dict):
        for k in ('results', 'items', 'data'):
            if isinstance(b.get(k), list) and b[k]: return b[k][0].get(key)
    return None

pid = first_id('/api/portfolios')
oid = first_id('/api/repo/orders')
tid = first_id('/api/chat/threads')
wid = first_id('/api/webhooks')

ENDPOINTS = [
    # user-facing
    ('/api/auth/me', user_tok), ('/api/dashboard', user_tok), ('/api/accounts', user_tok),
    ('/api/portfolios', user_tok), ('/api/sweeps', user_tok), ('/api/rules', user_tok),
    ('/api/alerts', user_tok), ('/api/notifications', user_tok), ('/api/wallets', user_tok),
    ('/api/wallet-transactions', user_tok), ('/api/cash-position', user_tok),
    ('/api/monitor', user_tok), ('/api/audit', user_tok), ('/api/billing', user_tok),
    ('/api/features', user_tok), ('/api/team', user_tok), ('/api/settings/account', user_tok),
    ('/api/reports/history', user_tok), ('/api/reports/templates', user_tok),
    ('/api/ai/suggestions', user_tok), ('/api/ai/forecast', user_tok),
    ('/api/ai/recommendation', user_tok), ('/api/ai/anomalies', user_tok),
    ('/api/market/repo', user_tok), ('/api/market/repo/backtest', user_tok),
    ('/api/repo/portfolios', user_tok), ('/api/repo/positions', user_tok),
    ('/api/repo/orders', user_tok), ('/api/repo/ledger', user_tok), ('/api/repo/providers', user_tok),
    ('/api/fund-flow/today', user_tok), ('/api/fx/quote?from=NGN&to=USD&amount=1000000', user_tok),
    ('/api/onboarding', user_tok), ('/api/compliance/sar', user_tok),
    ('/api/integrations/mine', user_tok), ('/api/apikeys', user_tok), ('/api/webhooks', user_tok),
    ('/api/chat/threads', user_tok), ('/api/verification/didit/status', user_tok),
    (f'/api/portfolios/{pid}/analytics', user_tok), (f'/api/repo/orders/{oid}', user_tok),
    (f'/api/chat/threads/{tid}/messages', user_tok), (f'/api/webhooks/{wid}/deliveries', user_tok),
    # manager
    ('/api/manager/dashboard', admin_tok), ('/api/manager/clients', admin_tok),
    ('/api/manager/pools', admin_tok), ('/api/manager/rates', admin_tok),
    ('/api/manager/risk', admin_tok), ('/api/manager/stress', admin_tok),
    ('/api/manager/maturity', admin_tok), ('/api/manager/vesting', admin_tok),
    ('/api/manager/market-rates', admin_tok), ('/api/manager/alloc-rules', admin_tok),
    # admin
    ('/api/admin/dashboard', admin_tok), ('/api/admin/health', admin_tok),
    ('/api/admin/system-status', admin_tok), ('/api/admin/onboarding', admin_tok),
    ('/api/admin/users', admin_tok), ('/api/admin/audit', admin_tok),
    ('/api/admin/global-settings', admin_tok), ('/api/admin/kyc', admin_tok),
]

MONEY = re.compile(r'amount|balance|capacity|utilized|exposure|volume|value|deployed|idle|swept|interest|notional', re.I)
PCT = re.compile(r'pct$|percent|utilization|allocation|apy', re.I)
DELTA_PCT = re.compile(r'changePct|impactPct|deltaPct|variancePct', re.I)
findings = []

def walk(node, path, ep):
    if isinstance(node, dict):
        for k, v in node.items(): walk(v, f'{path}.{k}', ep)
    elif isinstance(node, list):
        for i, v in enumerate(node[:25]): walk(v, f'{path}[{i}]', ep)
    elif isinstance(node, float) and (node != node or node in (float('inf'), float('-inf'))):
        findings.append(f'{ep}: non-finite {path}={node}')
    elif isinstance(node, str) and node.strip().lower() in ('nan', 'infinity', '-infinity', 'null'):
        findings.append(f'{ep}: literal {node!r} at {path}')
    elif isinstance(node, (int, float)) and not isinstance(node, bool):
        name = path.rsplit('.', 1)[-1].split('[')[0]
        if MONEY.search(name) and abs(node) > 1e12:
            findings.append(f'{ep}: absurd magnitude {path}={node:,.0f}')
        if name.lower() in ('balance',) and node < 0:
            findings.append(f'{ep}: negative {path}={node}')
        if PCT.search(name) and not DELTA_PCT.search(name) and (node < -1 or node > 10000):
            findings.append(f'{ep}: implausible {path}={node}')

print(f'Probing {len(ENDPOINTS)} endpoints on {BASE}\n')
for ep, tok in ENDPOINTS:
    if ':None' in ep or 'None' in ep.split('?')[0]:
        findings.append(f'{ep}: SKIPPED (no id available)'); continue
    s, body = req('GET', ep, tok)
    flag = '' if s < 400 else f'  << HTTP {s}'
    if s >= 500: findings.append(f'{ep}: HTTP {s} {str(body)[:140]}')
    if isinstance(body, (dict, list)): walk(body, '$', ep + flag)
    n = len(json.dumps(body)) if isinstance(body, (dict, list)) else 0
    print(f'{s}  {ep}  ({n}b){flag}')

print('\n=== FINDINGS ===' if findings else '\n=== CLEAN — no anomalies found ===')
for f in findings: print(' !', f)

# CI gate: skipped probes (no data to resolve ids from) are informational;
# anything else — 5xx, NaN, absurd magnitudes, negative balances — fails.
hard = [f for f in findings if 'SKIPPED' not in f]
sys.exit(1 if hard else 0)
