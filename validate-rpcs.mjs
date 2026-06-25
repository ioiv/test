import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const data = JSON.parse(readFileSync("output/rpc-static-scan.json", "utf8"));

const hardExcludes = [
  /etherscan|bscscan|arbiscan|basescan|polygonscan|snowtrace|ftmscan|moonscan|lineascan|abscan|opbnbscan|blockscout|explorer/i,
  /tokenlist|tokens\.|coingecko|coinmarketcap|uniswap\.org|docs\.|github\.com|githubusercontent|svg|\.png|\.jpg|\.jpeg|\.webp|\.gif/i,
  /safe-transaction|verify-with|telegram|discord|twitter|youtube|facebook|google|sentry|segment|analytics/i,
  /\/api(?:\/|$)|api\.(?:bscscan|etherscan|arbiscan|basescan|lineascan|snowtrace|polygonscan|ftmscan)/i,
  /xmlrpc\.php|graphql|alchemytech\.io|www\.ankr\.com/i,
  /localhost:3000|localhost:4000|profile\/social|pancakeswap\.finance\/swap|app\.uniswap\.org/i,
];

const rpcIncludes = [
  /rpc/i, /jsonrpc/i, /dataseed/i, /publicnode/i, /llamarpc/i, /drpc/i, /ankr\.com/i,
  /alchemy/i, /infura/i, /quicknode|quiknode/i, /thirdweb\.com/i, /merkle\.io/i,
  /blastapi/i, /nodereal/i, /nodies\.app/i, /meowrpc/i, /avax\.network\/ext\/bc\/C/i,
  /mainnet\.base\.org|sepolia\.base\.org/i, /cloudflare-eth\.com/i, /api\.mainnet-beta\.solana\.com/i,
  /api\.devnet\.solana\.com|api\.testnet\.solana\.com/i, /bnbchain\.org:8545/i,
  /rpcapi\.fantom\.network|rpc\.ftm\.tools|rpc\.fuse\.io|rpc\.linea\.build/i,
  /mainnet\.era\.zksync\.io|zkevm-rpc\.com|rpc\.immutable\.com/i,
  /pacific-rpc\.manta\.network|rpc\.api\.moonbeam\.network|rpc\.mainnet\.lukso\.network/i,
];

function urlsFromValue(value) {
  const matches = value.match(/(?:https?:|wss?:)\/\/[^"'`\s,)\]}]+/g) || [];
  if (/^(?:https?:|wss?:)\/\//.test(value)) matches.push(value);
  return [...new Set(matches.map(cleanUrl))];
}

function cleanUrl(url) {
  return url
    .replaceAll("\\/", "/")
    .replace(/[.,;:]+$/, "")
    .replace(/\$\{.*$/, "")
    .replace(/\{\{.*$/, "");
}

function isRpcUrl(url) {
  if (!/^https?:\/\//i.test(url) && !/^wss?:\/\//i.test(url)) return false;
  if (hardExcludes.some((re) => re.test(url))) return false;
  return rpcIncludes.some((re) => re.test(url));
}

function chainGuess(url) {
  const u = url.toLowerCase();
  if (/solana|mainnet-beta|devnet|testnet\.solana/.test(u)) return "Solana";
  if (/bsc|bnb|binance|56\.rpc/.test(u)) return "BSC/BNB";
  if (/polygon|matic|amoy|zkevm/.test(u)) return "Polygon";
  if (/avax|avalanche/.test(u)) return "Avalanche";
  if (/arbitrum|arb1|arb-/.test(u)) return "Arbitrum";
  if (/base/.test(u)) return "Base";
  if (/fantom|ftm/.test(u)) return "Fantom";
  if (/linea/.test(u)) return "Linea";
  if (/optimism|opbnb/.test(u)) return /opbnb/.test(u) ? "opBNB" : "Optimism";
  if (/zksync|era/.test(u)) return "zkSync Era";
  if (/manta/.test(u)) return "Manta";
  if (/moonbeam/.test(u)) return "Moonbeam";
  if (/immutable/.test(u)) return "Immutable zkEVM";
  if (/fuse/.test(u)) return "Fuse";
  if (/harmony|1666600000/.test(u)) return "Harmony";
  if (/abstract|abs\.xyz/.test(u)) return "Abstract";
  if (/lukso/.test(u)) return "Lukso";
  if (/velas/.test(u)) return "Velas";
  if (/eth|mainnet|cloudflare/.test(u)) return "Ethereum";
  return "";
}

async function postJson(url, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch {}
    return { ok: res.ok, status: res.status, text: text.slice(0, 160), json };
  } catch (error) {
    return { ok: false, status: 0, text: error.message, json: null };
  } finally {
    clearTimeout(timeout);
  }
}

async function validate(url) {
  if (/^wss?:\/\//i.test(url)) return { status: "ws-not-probed", detail: "" };
  if (/solana|mainnet-beta|devnet\.solana|testnet\.solana/i.test(url)) {
    const r = await postJson(url, { jsonrpc: "2.0", id: 1, method: "getHealth" });
    if (r.json?.result || /ok/i.test(r.text)) return { status: "ok", detail: "Solana getHealth" };
    return { status: "unconfirmed", detail: `${r.status} ${r.text}`.trim() };
  }
  const r = await postJson(url, { jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] });
  if (/^0x[0-9a-f]+$/i.test(r.json?.result || "")) return { status: "ok", detail: r.json.result };
  if (r.json?.error && /method|not found|unsupported|invalid/i.test(JSON.stringify(r.json.error))) {
    return { status: "rpc-error-response", detail: JSON.stringify(r.json.error).slice(0, 120) };
  }
  return { status: "unconfirmed", detail: `${r.status} ${r.text}`.trim() };
}

const bySite = [];
const allUrls = new Map();
for (const siteResult of data) {
  const urls = new Map();
  for (const candidate of siteResult.candidates) {
    for (const url of urlsFromValue(candidate.value)) {
      if (!isRpcUrl(url)) continue;
      if (!urls.has(url)) urls.set(url, { url, sources: new Set(), chain: chainGuess(url) });
      urls.get(url).sources.add(candidate.source);
      if (!allUrls.has(url)) allUrls.set(url, { url, chain: chainGuess(url) });
    }
  }
  bySite.push({ site: siteResult.site, urls: [...urls.values()] });
}

const validations = new Map();
const urls = [...allUrls.keys()];
let idx = 0;
async function worker() {
  while (idx < urls.length) {
    const url = urls[idx++];
    validations.set(url, await validate(url));
  }
}
await Promise.all(Array.from({ length: 8 }, worker));

const result = bySite.map((site) => ({
  site: site.site,
  rpcs: site.urls.map((item) => ({
    url: item.url,
    chain: item.chain,
    validation: validations.get(item.url),
    sources: [...item.sources],
  })),
}));

mkdirSync("output", { recursive: true });
writeFileSync("output/rpc-validated.json", JSON.stringify(result, null, 2));

let md = "# Embedded RPC scan results\n\n";
md += "Scope: public homepage/static JS scan. Validation probes used eth_chainId for EVM HTTP endpoints and getHealth for Solana HTTP endpoints. wss endpoints were not actively probed.\n\n";
for (const site of result) {
  md += `## ${site.site}\n`;
  if (!site.rpcs.length) {
    md += "- No RPC URL confirmed from static assets in this pass.\n\n";
    continue;
  }
  for (const rpc of site.rpcs) {
    const validation = rpc.validation?.status === "ok"
      ? `ok ${rpc.validation.detail}`
      : rpc.validation?.status || "unconfirmed";
    md += `- ${rpc.url}${rpc.chain ? ` (${rpc.chain})` : ""} - ${validation}\n`;
  }
  md += "\n";
}
writeFileSync("output/rpc-validated.md", md);
console.log(md);
