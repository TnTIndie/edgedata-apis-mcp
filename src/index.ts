#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const SERVER_NAME = 'edgedata-apis-mcp';
const SERVER_VERSION = '1.2.1';

export const RAPIDAPI_HOSTS = {
  predictionMarkets: 'prediction-markets-unified-api-polymarket-kalshi.p.rapidapi.com',
  remoteJobs: 'remote-ats-jobs-aggregator-api-greenhouse-lever-ashby.p.rapidapi.com',
  techStack: 'tech-stack-website-metadata-detector-api.p.rapidapi.com',
  shopify: 'shopify-store-products-catalog-fast-api.p.rapidapi.com',
  cryptoDefi: 'crypto-perpetual-funding-rates-arbitrage-defi-tvl-api.p.rapidapi.com',
  secEdgar: 'sec-edgar-company-filings-xbrl-financials-search-api.p.rapidapi.com',
  aiModels: 'ai-models-llm-pricing-benchmarks-hugging-face-api.p.rapidapi.com',
  ossSecurity: 'oss-package-security-vulnerabilities-supply-chain-api.p.rapidapi.com',
  macroFx: 'global-fx-rates-world-bank-macro-us-treasury-api.p.rapidapi.com',
  fdaTrials: 'fda-drug-safety-recalls-clinical-trials-api.p.rapidapi.com',
  aviationHazards: 'aviation-weather-earthquakes-space-hazards-api.p.rapidapi.com',
} as const;

async function callRapidApi(
  host: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {},
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  const apiKey = process.env.RAPIDAPI_KEY?.trim();
  if (!apiKey) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              ok: false,
              // audit MCP-01: same { code, message } shape as the APIs' own errors
              error: {
                code: 'MISSING_RAPIDAPI_KEY',
                message:
                  'Set the RAPIDAPI_KEY environment variable with your free RapidAPI key from https://rapidapi.com/user/tamnt',
              },
            },
            null,
            2,
          ),
        },
      ],
    };
  }

  const url = new URL(`https://${host}${path}`);
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'x-rapidapi-key': apiKey,
        'x-rapidapi-host': host,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `HTTP ${res.status} from ${host}${path}: ${text.slice(0, 2000)}`,
          },
        ],
      };
    }
    return {
      content: [{ type: 'text', text }],
    };
  } catch (err) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: `Network error calling ${host}${path}: ${err instanceof Error ? err.message : String(err)}`,
        },
      ],
    };
  }
}

export function createEdgeDataMcpServer(): McpServer {
  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  // 1. Prediction Markets
  server.tool(
    'prediction_markets_search',
    'Search live Polymarket & Kalshi prediction markets by keyword or category with real-time odds and volume.',
    {
      q: z.string().optional().describe('Search keyword (e.g. bitcoin, fed, election, ai)'),
      platform: z.enum(['all', 'polymarket', 'kalshi']).optional().describe('Filter by platform'),
      limit: z.number().int().min(1).max(50).optional().describe('Max markets to return (default 10)'),
    },
    // Keyword search lives on /v1/markets/search; /v1/markets ignores q.
    async ({ q, platform, limit }) =>
      q
        ? callRapidApi(RAPIDAPI_HOSTS.predictionMarkets, '/v1/markets/search', { q, platform, limit })
        : callRapidApi(RAPIDAPI_HOSTS.predictionMarkets, '/v1/markets', { platform, limit }),
  );

  server.tool(
    'prediction_markets_arbitrage',
    'Scan cross-platform prediction market price spreads and arbitrage opportunities between Polymarket and Kalshi.',
    {
      q: z.string().optional().describe('Optional topic keyword to match markets across platforms (e.g. fed, bitcoin)'),
      minSpread: z.number().min(0).max(100).optional().describe('Minimum spread percentage (e.g. 2)'),
      limit: z.number().int().min(1).max(50).optional().describe('Max opportunities to return'),
    },
    async ({ q, minSpread, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.predictionMarkets, '/v1/compare', { q, minSpreadPct: minSpread, limit }),
  );

  // 2. SEC EDGAR
  server.tool(
    'sec_company_financials',
    'Get normalized annual or quarterly US SEC EDGAR XBRL financial statements (Income Statement, Balance Sheet, Cash Flow, FCF, Margins, ROE, YoY growth) by ticker or CIK.',
    {
      tickerOrCik: z.string().min(1).describe('Stock ticker (e.g. AAPL, NVDA, MSFT) or 10-digit SEC CIK'),
      period: z.enum(['annual', 'quarterly']).optional().describe('Statement period (default annual)'),
      years: z.number().int().min(1).max(20).optional().describe('Number of periods to return (default 5)'),
    },
    async ({ tickerOrCik, period, years }) =>
      callRapidApi(
        RAPIDAPI_HOSTS.secEdgar,
        `/v1/companies/${encodeURIComponent(tickerOrCik)}/financials`,
        { period, years },
      ),
  );

  server.tool(
    'sec_filings_search',
    'Run official SEC EDGAR EFTS full-text keyword search across all public 10-K, 10-Q, 8-K, and S-1 filings.',
    {
      q: z.string().min(2).describe('Search keyword or quoted phrase (e.g. "artificial intelligence")'),
      forms: z.string().optional().describe('Comma-separated forms (e.g. 10-K,8-K)'),
      startDate: z.string().optional().describe('Start filing date YYYY-MM-DD'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ q, forms, startDate, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.secEdgar, '/v1/filings/search', { q, forms, startDate, limit }),
  );

  server.tool(
    'sec_form_d_startups',
    'Discover recent US SEC Form D startup and private-fund fundraising filings filterable by US state and keyword.',
    {
      q: z.string().optional().describe('Optional keyword (e.g. AI, biotech, robotics)'),
      state: z.string().length(2).optional().describe('2-letter US state code (e.g. CA, NY, DE, TX)'),
      days: z.number().int().min(1).max(365).optional().describe('Lookback days (default 30)'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ q, state, days, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.secEdgar, '/v1/filings/form-d', { q, state, days, limit }),
  );

  server.tool(
    'sec_insider_transactions',
    'Get parsed SEC Form 4/5 insider transactions for a company: owner and role, transaction code and meaning, shares, price, value, acquired/disposed, shares owned after, derivative details, Rule 10b5-1 flag, footnotes, plus a summary of open-market purchases (P) and sales (S).',
    {
      tickerOrCik: z.string().min(1).describe('Stock ticker (e.g. AAPL, NVDA, BRK-B) or SEC CIK (e.g. 320193)'),
      limit: z.number().int().min(1).max(20).optional().describe('Number of most recent Form 4/5 filings to parse (default 10)'),
      code: z.string().optional().describe('Comma-separated transaction codes to keep, e.g. P,S (P purchase, S sale, A award, M option exercise, F tax withholding, G gift)'),
      includeDerivative: z.boolean().optional().describe('Include derivative-table rows such as options/RSUs (default true)'),
      startDate: z.string().optional().describe('Only filings filed on/after this date (YYYY-MM-DD)'),
      endDate: z.string().optional().describe('Only filings filed on/before this date (YYYY-MM-DD)'),
    },
    async ({ tickerOrCik, ...q }) =>
      callRapidApi(RAPIDAPI_HOSTS.secEdgar, `/v1/companies/${encodeURIComponent(tickerOrCik)}/insider-transactions`, q),
  );

  server.tool(
    'sec_13f_holdings',
    'Get the 13F-HR holdings of an institutional manager (latest filing or a given accession): issuer, CUSIP, class, shares, value in USD, put/call, plus cover-page totals and the 8 most recent 13F filings.',
    {
      tickerOrCik: z.string().min(1).describe('Filer CIK (e.g. 1067983 for Berkshire Hathaway) or ticker of a company that files 13F'),
      accession: z.string().optional().describe('Specific 13F-HR accession number, e.g. 0001193125-26-463399 (default latest)'),
      putCall: z.enum(['all', 'none', 'put', 'call']).optional().describe('all (default), none (exclude options), put or call'),
      sort: z.enum(['value_desc', 'shares_desc', 'issuer_asc']).optional().describe('Sort order (default value_desc)'),
      limit: z.number().int().min(1).max(1000).optional().describe('Maximum holdings (default 100)'),
    },
    async ({ tickerOrCik, ...q }) =>
      callRapidApi(RAPIDAPI_HOSTS.secEdgar, `/v1/companies/${encodeURIComponent(tickerOrCik)}/13f-holdings`, q),
  );

  server.tool(
    'sec_latest_filings',
    'Get the newest filings accepted by SEC EDGAR across all companies (current-events feed), newest first, optionally filtered by form type; insider forms list every party, 8-Ks include their item lines.',
    {
      forms: z.string().optional().describe('Comma-separated form types (max 5), e.g. 8-K or 4,SCHEDULE 13D; each also matches its /A amendment'),
      limit: z.number().int().min(1).max(100).optional().describe('Maximum filings (default 40)'),
    },
    async ({ forms, limit }) => callRapidApi(RAPIDAPI_HOSTS.secEdgar, '/v1/filings/latest', { forms, limit }),
  );

  // 3. FDA Drug Safety & Clinical Trials
  server.tool(
    'fda_drug_safety_brief',
    'Get an all-in-one US FDA drug safety brief: Boxed Warnings, FDA label, FAERS real-world adverse events + serious rate %, active recalls, and recruiting clinical trials.',
    {
      drug: z.string().min(1).describe('Drug brand or generic name (e.g. ozempic, semaglutide, metformin)'),
    },
    async ({ drug }) =>
      callRapidApi(RAPIDAPI_HOSTS.fdaTrials, '/v1/drugs/safety-brief', { drug }),
  );

  server.tool(
    'fda_drug_interactions',
    'Screen 2 to 5 drugs against official FDA Structured Product Labels (SPL) for documented drug-drug interactions and contraindications.',
    {
      drugs: z.string().min(3).describe('Comma-separated drug names (e.g. warfarin,ibuprofen,aspirin)'),
    },
    async ({ drugs }) =>
      callRapidApi(RAPIDAPI_HOSTS.fdaTrials, '/v1/drugs/interactions', { drugs }),
  );

  server.tool(
    'fda_reaction_top_drugs',
    'For one MedDRA adverse reaction term (e.g. rhabdomyolysis), get the drugs most often listed on FDA FAERS reports with that reaction: report counts, % of reaction reports, total reports and serious/non-serious split. Reports do not establish causation.',
    {
      reaction: z.string().min(1).max(100).describe('MedDRA preferred term, case-insensitive exact term (e.g. rhabdomyolysis, hepatotoxicity)'),
      groupBy: z.enum(['generic', 'product']).optional().describe('generic (openFDA-harmonized generic name, default) or product (drug name as reported)'),
      seriousOnly: z.boolean().optional().describe('Count serious reports only (default false)'),
      sex: z.enum(['all', 'male', 'female']).optional().describe('Patient sex filter (default all)'),
      ageMin: z.number().int().min(0).max(120).optional().describe('Minimum patient onset age in years'),
      ageMax: z.number().int().min(0).max(120).optional().describe('Maximum patient onset age in years'),
      limit: z.number().int().min(1).max(100).optional().describe('Number of drugs to return (default 20)'),
    },
    async (q) => callRapidApi(RAPIDAPI_HOSTS.fdaTrials, '/v1/drugs/adverse-events/by-reaction', q),
  );

  server.tool(
    'clinical_trials_search',
    'Search ClinicalTrials.gov v2 studies by condition, intervention/drug, sponsor, and recruitment status; add lat/lon (and radius/unit) to find trials with a site near a location, ordered by nearest site distance.',
    {
      condition: z.string().optional().describe('Medical condition (e.g. obesity, diabetes, oncology)'),
      intervention: z.string().optional().describe('Drug or therapy intervention (e.g. semaglutide)'),
      sponsor: z.string().optional().describe('Lead sponsor name'),
      status: z.string().optional().describe('Recruitment status (default RECRUITING, or ALL)'),
      limit: z.number().int().min(1).max(50).optional(),
      lat: z.number().min(-90).max(90).optional().describe('Latitude of a search point; with lon, keeps only trials with a site within radius and adds nearestSite/sitesWithinRadius'),
      lon: z.number().min(-180).max(180).optional().describe('Longitude of the search point (requires lat)'),
      radius: z.number().min(1).max(500).optional().describe('Search radius in unit, only with lat/lon (default 50)'),
      unit: z.enum(['mi', 'km']).optional().describe('Unit for radius and nearestSite.distance (default mi)'),
    },
    async ({ condition, intervention, sponsor, status, limit, lat, lon, radius, unit }) =>
      callRapidApi(RAPIDAPI_HOSTS.fdaTrials, '/v1/trials/search', {
        condition,
        intervention,
        sponsor,
        status,
        limit,
        lat,
        lon,
        radius,
        unit,
      }),
  );

  // 4. Crypto Perpetual Funding & DeFi TVL
  server.tool(
    'crypto_funding_arbitrage',
    'Find live cross-exchange crypto perpetual funding rate arbitrage spreads across Hyperliquid, dYdX v4, OKX, and Gate.io.',
    {
      limit: z.number().int().min(1).max(50).optional().describe('Max arbitrage pairs to return'),
      minApr: z.number().optional().describe('Minimum annualized spread APR %'),
    },
    async ({ limit, minApr }) =>
      callRapidApi(RAPIDAPI_HOSTS.cryptoDefi, '/v1/funding/arbitrage', { limit, minApr }),
  );

  server.tool(
    'defi_protocol_tvl',
    'List top blockchains by DeFi Total Value Locked (TVL) and global market share via DeFiLlama.',
    {
      search: z.string().optional().describe('Optional chain name or token filter (e.g. Ethereum, Solana, Base, Arbitrum)'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ search, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.cryptoDefi, '/v1/defi/chains', { search, limit }),
  );

  // 5. AI Models & LLM Pricing
  server.tool(
    'llm_pricing_compare',
    'Compare live LLM token pricing, context windows, and capabilities across 300+ models from OpenAI, Anthropic, Google, Meta, DeepSeek, and xAI.',
    {
      q: z.string().optional().describe('Search keyword (e.g. claude, gpt-4o, gemini, deepseek)'),
      provider: z.string().optional().describe('Filter by provider slug'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ q, provider, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.aiModels, '/v1/llm/models', { q, provider, limit }),
  );

  server.tool(
    'ai_cost_estimate',
    'Calculate exact USD cost for an LLM prompt/completion workload across top models.',
    {
      inputTokens: z.number().int().min(1).describe('Number of input tokens (e.g. 1000000)'),
      outputTokens: z.number().int().min(0).describe('Number of output tokens (e.g. 250000)'),
      provider: z.string().optional().describe('Optional provider slug filter (e.g. openai, anthropic, google)'),
    },
    async ({ inputTokens, outputTokens, provider }) =>
      callRapidApi(RAPIDAPI_HOSTS.aiModels, '/v1/llm/estimate', {
        inputTokens,
        outputTokens,
        provider,
      }),
  );

  // 6. OSS Package Security
  server.tool(
    'oss_package_audit',
    'Audit an open-source package (npm, PyPI, Go, Maven, Cargo, NuGet) for OSV vulnerabilities, CVSS severity, fixed versions, and CISA KEV active exploitation status.',
    {
      ecosystem: z.string().min(1).describe('Ecosystem (npm, PyPI, Go, Maven, crates.io, NuGet)'),
      name: z.string().min(1).describe('Package name (e.g. lodash, requests, next)'),
      version: z.string().optional().describe('Optional package version (e.g. 4.17.20)'),
    },
    async ({ ecosystem, name, version }) =>
      callRapidApi(RAPIDAPI_HOSTS.ossSecurity, '/v1/packages/audit', { ecosystem, name, version }),
  );

  server.tool(
    'cisa_kev_exploits',
    'Query the official CISA Known Exploited Vulnerabilities (KEV) catalog for actively exploited CVEs and ransomware alerts.',
    {
      q: z.string().optional().describe('Keyword or vendor/product filter (e.g. chrome, cisco, apache)'),
      ransomwareOnly: z.boolean().optional().describe('Filter only ransomware-linked CVEs'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ q, ransomwareOnly, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.ossSecurity, '/v1/cisa/kev', { q, ransomwareOnly, limit }),
  );

  server.tool(
    'cve_search',
    'Search NIST NVD CVEs by keyword, publication date range (max 120 days), CVSS v3 severity, CWE and CISA KEV membership. Each CVE includes CVSS base score and vector, CWE ids with names, CISA KEV date and FIRST EPSS exploit probability. With no filter returns CVEs from the last 7 days.',
    {
      q: z.string().max(100).optional().describe('Keyword(s) matched against CVE descriptions, all words must match (e.g. log4j)'),
      severity: z.enum(['low', 'medium', 'moderate', 'high', 'critical']).optional().describe('CVSS v3 severity'),
      publishedFrom: z.string().optional().describe('First publication day YYYY-MM-DD (UTC, inclusive)'),
      publishedTo: z.string().optional().describe('Last publication day YYYY-MM-DD (UTC, inclusive); range at most 120 days'),
      cweId: z.string().optional().describe('Only CVEs mapped to this CWE (CWE-79 or 79)'),
      kevOnly: z.boolean().optional().describe('Only CVEs in the CISA KEV catalog (default false)'),
      sort: z.enum(['newest', 'oldest']).optional().describe('Publication order (default newest)'),
      limit: z.number().int().min(1).max(50).optional().describe('Max CVEs (default 20)'),
      offset: z.number().int().min(0).max(100000).optional().describe('Results to skip in the chosen order (default 0)'),
    },
    async (q) => callRapidApi(RAPIDAPI_HOSTS.ossSecurity, '/v1/cves/search', q),
  );

  // 7. Global FX, World Bank Macro & US Treasury
  server.tool(
    'fx_convert_and_rates',
    'Get official ECB daily foreign exchange rates (30 major currencies) or U.S. Treasury reporting FX rates (140+ currencies).',
    {
      base: z.string().length(3).optional().describe('Base currency ISO-3 code (default USD)'),
      symbols: z.string().optional().describe('Comma-separated target currencies (e.g. EUR,GBP,JPY,SGD)'),
      source: z.enum(['ecb', 'treasury']).optional().describe('Official FX source (default ecb; use treasury for VND/AED/SAR/TWD)'),
    },
    async ({ base, symbols, source }) =>
      callRapidApi(RAPIDAPI_HOSTS.macroFx, '/v1/fx/latest', { base, symbols, source }),
  );

  server.tool(
    'world_bank_macro',
    'Fetch World Bank macroeconomic snapshot (GDP, inflation, unemployment, population) and official local USD FX rate for any country.',
    {
      country: z.string().min(2).describe('ISO-2/ISO-3 country code (e.g. US, VN, DE, JP)'),
    },
    async ({ country }) =>
      callRapidApi(RAPIDAPI_HOSTS.macroFx, `/v1/macro/country/${encodeURIComponent(country)}`),
  );

  server.tool(
    'us_treasury_debt',
    'Get official U.S. Treasury daily national debt to the penny and debt growth velocity.',
    {
      days: z.number().int().min(1).max(365).optional().describe('Number of recent reporting days to return (default 30)'),
    },
    async ({ days }) =>
      callRapidApi(RAPIDAPI_HOSTS.macroFx, '/v1/treasury/debt', { days }),
  );

  server.tool(
    'treasury_yield_curve',
    'Get the official U.S. Treasury daily par yield curve (nominal 1M-30Y or real/TIPS 5Y-30Y) for the latest business day on or before a date, with 10Y-2Y, 10Y-3M and 30Y-5Y spreads in bp, an inversion flag, and optional prior-day history.',
    {
      curve: z.enum(['nominal', 'real']).optional().describe('nominal (default, since 1990) or real (TIPS, since 2003)'),
      date: z.string().optional().describe('Target date YYYY-MM-DD (default today); latest curve on or before it is returned'),
      days: z.number().int().min(1).max(60).optional().describe('Business-day curves to include in history, newest first (default 1)'),
    },
    async ({ curve, date, days }) => callRapidApi(RAPIDAPI_HOSTS.macroFx, '/v1/treasury/yield-curve', { curve, date, days }),
  );

  server.tool(
    'us_reference_rates',
    'Get NY Fed reference rates: SOFR, EFFR (with FOMC target range), OBFR, TGCR, BGCR (rate, percentiles, volume in USD billions) and SOFR averages/Index. rate=all returns the latest of each; a single rate returns its last N business days.',
    {
      rate: z.enum(['all', 'sofr', 'effr', 'obfr', 'tgcr', 'bgcr', 'sofrai']).optional().describe('Which rate (default all; all ignores limit)'),
      limit: z.number().int().min(1).max(500).optional().describe('Most recent business days for a single rate (default 10)'),
    },
    async ({ rate, limit }) => callRapidApi(RAPIDAPI_HOSTS.macroFx, '/v1/rates/reference', { rate, limit }),
  );

  server.tool(
    'us_mortgage_rates',
    'Get weekly U.S. 30-year and 15-year fixed mortgage rates (Freddie Mac PMMS) with week-over-week and year-over-year change in basis points.',
    {
      weeks: z.number().int().min(1).max(520).optional().describe('Weekly releases to include, newest first (default 12)'),
    },
    async ({ weeks }) => callRapidApi(RAPIDAPI_HOSTS.macroFx, '/v1/rates/mortgage', { weeks }),
  );

  // 8. Shopify Intelligence
  server.tool(
    'shopify_store_detect',
    'Detect whether a domain runs Shopify, its active theme, 45+ installed Shopify apps, payment methods, and social links.',
    {
      domain: z.string().min(3).describe('Public store domain (e.g. allbirds.com, gymshark.com)'),
    },
    async ({ domain }) =>
      callRapidApi(RAPIDAPI_HOSTS.shopify, '/v1/store/detect', { domain }),
  );

  server.tool(
    'shopify_products_list',
    'Extract normalized products, prices, discounts, and stock availability from any public Shopify store.',
    {
      domain: z.string().min(3).describe('Public Shopify store domain (e.g. allbirds.com)'),
      limit: z.number().int().min(1).max(50).optional(),
      sort: z.enum(['newest', 'price_asc', 'price_desc', 'discount_desc']).optional().describe('Sort order (omit for store default order)'),
    },
    async ({ domain, limit, sort }) =>
      callRapidApi(RAPIDAPI_HOSTS.shopify, '/v1/products', { domain, limit, sort }),
  );

  // 9. Tech Stack Detector
  server.tool(
    'tech_stack_detect',
    'Detect a website tech stack (frameworks, CDN, CMS, analytics, payments), HTTP security headers, and OpenGraph metadata.',
    {
      url: z.string().min(3).describe('Public website URL or domain (e.g. stripe.com, vercel.com)'),
    },
    async ({ url }) =>
      callRapidApi(RAPIDAPI_HOSTS.techStack, '/v1/detect', { url }),
  );

  // 10. Remote & ATS Jobs
  server.tool(
    'remote_jobs_search',
    'Search live direct-employer tech and remote jobs aggregated from 6 official company ATS platforms (Greenhouse, Lever, Ashby, SmartRecruiters, Recruitee, Breezy).',
    {
      q: z.string().optional().describe('Role or skill keyword (e.g. rust, ai engineer, typescript)'),
      location: z.string().optional().describe('Optional location filter'),
      remoteOnly: z.boolean().optional().describe('Restrict to remote-friendly roles only'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ q, location, remoteOnly, limit }) =>
      callRapidApi(RAPIDAPI_HOSTS.remoteJobs, '/v1/jobs', { q, location, remoteOnly, limit }),
  );

  // 11. Aviation Weather, Earthquakes & Space Hazards
  server.tool(
    'aviation_airport_briefing',
    'Get an all-in-one aviation weather briefing for any global ICAO airport: runways, decoded METAR flight category (VFR/IFR), TAF forecast, and nearby turbulence/icing PIREPs.',
    {
      icao: z.string().min(3).max(4).describe('4-letter ICAO airport code (e.g. KJFK, EGLL, VVNB, WSSS)'),
      radiusNm: z.number().int().min(10).max(500).optional().describe('PIREP search radius in nautical miles (default 150)'),
    },
    async ({ icao, radiusNm }) =>
      callRapidApi(RAPIDAPI_HOSTS.aviationHazards, '/v1/aviation/briefing', { icao, radiusNm }),
  );

  server.tool(
    'earthquakes_and_space_weather',
    'Query live USGS global earthquakes (with magnitude/tsunami/radius filters) or NOAA SWPC Space Weather (R/S/G storm scales, Kp geomagnetic index, solar wind).',
    {
      feed: z.enum(['earthquakes', 'space_weather', 'natural_hazards']).describe('Which official US Gov hazard feed to query'),
      minMagnitude: z.number().min(0).max(10).optional().describe('Minimum earthquake magnitude (when feed=earthquakes, default 4.5)'),
      days: z.number().int().min(1).max(90).optional().describe('Lookback days (default 7 for earthquakes, 30 for natural_hazards)'),
      limit: z.number().int().min(1).max(50).optional(),
    },
    async ({ feed, minMagnitude, days, limit }) => {
      if (feed === 'space_weather') {
        // /v1/space-weather rejects alertsLimit > 30 with 400 (limit allows 50 for the other feeds).
        return callRapidApi(RAPIDAPI_HOSTS.aviationHazards, '/v1/space-weather', { alertsLimit: Math.min(limit ?? 10, 30) });
      }
      if (feed === 'natural_hazards') {
        return callRapidApi(RAPIDAPI_HOSTS.aviationHazards, '/v1/hazards/events', { days: days ?? 30, limit: limit ?? 20 });
      }
      return callRapidApi(RAPIDAPI_HOSTS.aviationHazards, '/v1/earthquakes', {
        minMagnitude: minMagnitude ?? 4.5,
        days: days ?? 7,
        limit: limit ?? 20,
      });
    },
  );

  server.tool(
    'earthquakes_search',
    'Search the USGS ComCat earthquake catalog over any date window since 1900 with magnitude range, radius around a point, event type, sort and paging; returns events (magnitude, place, time, depth, coordinates) and paging meta (hasMore, nextOffset). Windows over 366 days need minMagnitude >= 4.5.',
    {
      start: z.string().optional().describe('Window start, YYYY-MM-DD or ISO 8601 (default end minus 30 days)'),
      end: z.string().optional().describe('Window end (exclusive), YYYY-MM-DD or ISO 8601 (default now)'),
      minMagnitude: z.number().min(-2).max(10).optional().describe('Minimum magnitude (default 2.5)'),
      maxMagnitude: z.number().min(-2).max(10).optional().describe('Maximum magnitude'),
      lat: z.number().min(-90).max(90).optional().describe('Center latitude for a radius search (with lon)'),
      lon: z.number().min(-180).max(180).optional().describe('Center longitude for a radius search (with lat)'),
      radiusKm: z.number().int().min(1).max(20001).optional().describe('Radius in km around lat/lon (default 500)'),
      eventType: z.string().optional().describe('Seismic event type, e.g. earthquake (default), quarry blast, explosion, or all'),
      orderBy: z.enum(['time', 'time-asc', 'magnitude', 'magnitude-asc']).optional().describe('Sort order (default time)'),
      limit: z.number().int().min(1).max(1000).optional().describe('Events per page (default 100)'),
      offset: z.number().int().min(0).max(19000).optional().describe('Matching events to skip, for paging (default 0)'),
    },
    async (q) => callRapidApi(RAPIDAPI_HOSTS.aviationHazards, '/v1/earthquakes/search', q),
  );

  return server;
}

async function main() {
  const server = createEdgeDataMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Run stdio server only when executed directly (works across npx, symlinks, Windows shims & node)
const isDirectExecution = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return process.argv[1].endsWith('index.js') || process.argv[1].endsWith('edgedata-apis-mcp');
  }
})();

if (isDirectExecution) {
  main().catch((err) => {
    console.error(`[${SERVER_NAME}] Fatal error:`, err);
    process.exit(1);
  });
}
