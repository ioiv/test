import { writeFileSync, mkdirSync } from "node:fs";
import { URL } from "node:url";

const sites = [
  "https://bscpad.com/",
  "https://trustpad.io/",
  "https://seedify.fund/",
  "https://www.poolz.finance/",
  "https://pad.chaingpt.org/",
  "https://bullperks.com/",
  "https://duckstarter.io/",
  "https://bscs.finance/",
  "https://launchpad.bscs.finance/",
  "https://gamezone.io/",
  "https://www.pinksale.finance/",
  "https://polkastarter.com/",
  "https://daomaker.com/",
  "https://pancakeswap.finance/",
  "https://metavpad.com/",
  "https://velaspad.io/",
];

const rpcHints = [
  "rpc", "jsonrpc", "dataseed", "ankr", "alchemy", "infura", "quicknode",
  "quiknode", "blastapi", "drpc", "llamarpc", "publicnode", "nodereal",
  "blockpi", "chainstack", "getblock", "moralis", "thirdweb", "trongrid",
  "polygon-rpc", "bsc-dataseed", "binance.org", "avax.network",
  "solana", "mainnet", "testnet", "eth-mainnet", "bsc-mainnet",
  "base-mainnet", "arbitrum", "optimism", "fantom", "gnosis", "scroll",
  "linea", "klaytn", "celo", "moonbeam", "cronos", "oasis", "velas",
];

const apiFalsePositiveHints = [
  "api.coingecko", "api.coinmarketcap", "google", "googletagmanager",
  "sentry", "segment", "intercom", "analytics", "facebook", "twitter",
  "discord", "telegram", "youtube", "cloudfront", "fonts.", "fontawesome",
  "ipfs.io/ipfs", "metadata", "api.thegraph.com/subgraphs", "gateway.pinata",
];

const urlRe = /(?:https?:|wss?:)\/\/[^"'`\\<>\s)\]}]+/g;
const escapedUrlRe = /(?:https?:|wss?:)\\?\/\\?\/[^"'`<>\s)\]}]+/g;
const envRpcRe = /(?:(?:NEXT_PUBLIC_|REACT_APP_|VITE_)?[A-Z0-9_]*(?:RPC|PROVIDER|NODE|ENDPOINT)[A-Z0-9_]*\s*[:=]\s*["'`][^"'`]{8,}["'`])/g;

function normalizeUrl(raw) {
  return raw
    .replaceAll("\\/", "/")
    .replace(/[.,;:]+$/, "")
    .replace(/&quot.*$/, "")
    .replace(/\\u0026/g, "&");
}

function isLikelyRpc(candidate, context = "") {
  const haystack = `${candidate} ${context}`.toLowerCase();
  if (apiFalsePositiveHints.some((hint) => haystack.includes(hint))) return false;
  if (rpcHints.some((hint) => haystack.includes(hint))) return true;
  return false;
}

function extractCandidates(text, source) {
  const out = [];
  for (const re of [urlRe, escapedUrlRe]) {
    for (const match of text.matchAll(re)) {
      const value = normalizeUrl(match[0]);
      const start = Math.max(0, match.index - 120);
      const end = Math.min(text.length, match.index + match[0].length + 120);
      const context = text.slice(start, end).replace(/\s+/g, " ");
      if (isLikelyRpc(value, context)) out.push({ value, source, context });
    }
  }
  for (const match of text.matchAll(envRpcRe)) {
    const value = match[0].replace(/\s+/g, " ");
    out.push({ value, source, context: value });
  }
  return out;
}

async function fetchText(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126 Safari/537.36",
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,text/javascript,application/javascript,*/*;q=0.8",
      },
    });
    const contentType = res.headers.get("content-type") || "";
    const body = await res.text();
    return { ok: res.ok, status: res.status, url: res.url, contentType, body };
  } catch (error) {
    return { ok: false, status: 0, url, contentType: "", body: "", error: error.message };
  } finally {
    clearTimeout(timeout);
  }
}

function resolveAsset(base, src) {
  try {
    return new URL(src.replaceAll("&amp;", "&"), base).href;
  } catch {
    return null;
  }
}

function extractAssetUrls(html, base) {
  const assets = new Set();
  const patterns = [
    /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi,
    /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*(?:as=["']script["']|rel=["'](?:preload|modulepreload)["'])[^>]*>/gi,
    /<link\b[^>]*(?:as=["']script["']|rel=["'](?:preload|modulepreload)["'])[^>]*\bhref=["']([^"']+)["'][^>]*>/gi,
  ];
  for (const pattern of patterns) {
    for (const match of html.matchAll(pattern)) {
      const asset = resolveAsset(base, match[1]);
      if (asset) assets.add(asset);
    }
  }
  return [...assets].filter((asset) => /\.(?:js|mjs)(?:[?#].*)?$/i.test(asset));
}

function sameOriginOrCdn(siteUrl, assetUrl) {
  const site = new URL(siteUrl);
  const asset = new URL(assetUrl);
  if (site.origin === asset.origin) return true;
  return /(?:vercel|netlify|cloudfront|cloudflare|jsdelivr|unpkg|cdn|static|assets)/i.test(asset.hostname);
}

async function scanSite(site) {
  const seenAssets = new Set();
  const candidates = [];
  const pages = [];
  const home = await fetchText(site);
  pages.push({ url: home.url, status: home.status, contentType: home.contentType, error: home.error });
  candidates.push(...extractCandidates(home.body, home.url));

  const queue = extractAssetUrls(home.body, home.url).filter((asset) => sameOriginOrCdn(home.url || site, asset));
  for (const asset of queue.slice(0, 80)) {
    if (seenAssets.has(asset)) continue;
    seenAssets.add(asset);
    const fetched = await fetchText(asset);
    pages.push({ url: fetched.url, status: fetched.status, contentType: fetched.contentType, error: fetched.error });
    candidates.push(...extractCandidates(fetched.body, fetched.url));
    for (const nested of extractAssetUrls(fetched.body, fetched.url)) {
      if (!seenAssets.has(nested) && sameOriginOrCdn(home.url || site, nested)) queue.push(nested);
    }
  }

  const unique = new Map();
  for (const candidate of candidates) {
    const key = candidate.value;
    if (!unique.has(key)) unique.set(key, candidate);
  }

  return { site, fetched: pages.length, pages, candidates: [...unique.values()] };
}

const results = [];
for (const site of sites) {
  console.error(`scan ${site}`);
  results.push(await scanSite(site));
}

mkdirSync("output", { recursive: true });
writeFileSync("output/rpc-static-scan.json", JSON.stringify(results, null, 2));
for (const result of results) {
  console.log(`\n## ${result.site}`);
  if (!result.candidates.length) {
    console.log("(no static candidates)");
    continue;
  }
  for (const candidate of result.candidates) {
    console.log(`- ${candidate.value}`);
    console.log(`  source: ${candidate.source}`);
  }
}
